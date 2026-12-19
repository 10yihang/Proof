use crate::{fingerprint, git, guarded_file::BoundFile, model::*, now, Error, Proof, Result};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

const PAGE: usize = 100;
const CHUNK: usize = 1000;
const CHUNK_BYTES: usize = 8 * 1024 * 1024;
const FORMAT: &str = "--format=%H%x00%P%x00%an%x00%aI%x00%s";

pub(crate) struct GraphSnapshot {
    id: String,
    version: String,
    workspace_id: String,
    scope: String,
    tips: Vec<u8>,
    labels: BTreeMap<String, Vec<String>>,
    branches: Vec<BranchEntry>,
    head: Option<String>,
    captured_at: u64,
    shallow: bool,
    source_shape: String,
    boundaries: HashSet<String>,
    ordered: Option<GraphChunk>,
}

struct GraphChunk {
    offset: usize,
    commits: Vec<CommitEntry>,
    complete: bool,
}
impl GraphChunk {
    fn page(&self, offset: usize) -> Option<(Vec<CommitEntry>, bool)> {
        let index = offset.checked_sub(self.offset)?;
        if index > self.commits.len() || (!self.complete && index + PAGE >= self.commits.len()) {
            return None;
        }
        let end = (index + PAGE).min(self.commits.len());
        Some((
            self.commits[index..end].to_vec(),
            end < self.commits.len() || !self.complete,
        ))
    }
    fn retained_bytes(&self) -> usize {
        self.commits.capacity() * std::mem::size_of::<CommitEntry>()
            + self
                .commits
                .iter()
                .map(|c| {
                    c.oid.capacity()
                        + c.author.capacity()
                        + c.date.capacity()
                        + c.subject.capacity()
                        + c.refs.capacity()
                        + c.parents.capacity() * std::mem::size_of::<String>()
                        + c.parents.iter().map(String::capacity).sum::<usize>()
                        + c.boundary.as_ref().map_or(0, String::capacity)
                })
                .sum::<usize>()
    }
}

fn graph_version(refs: &[u8], head: &str, branch: &str, shape: &GraphShape) -> String {
    fingerprint(&[
        refs,
        head.as_bytes(),
        branch.as_bytes(),
        shape.fingerprint.as_bytes(),
    ])
}

impl Proof {
    /// Cheap change detection for a renderer's cached history. Include tags,
    /// non-current local/remote branches and topology overrides, not only HEAD.
    /// Each renderer compares its own version, so one window cannot consume
    /// another window's invalidation.
    pub fn history_graph_version(&self, workspace_id: &str) -> Result<String> {
        let workspace = self.store.workspace(workspace_id)?;
        let git = self.git()?;
        let refs = graph_refs(&git, &workspace)?;
        let head = git.head(&workspace)?.unwrap_or_default();
        let branch = graph_branch(&git, &workspace)?.unwrap_or_default();
        let shape = shape_from_refs(&workspace, &refs)?;
        Ok(graph_version(&refs, &head, &branch, &shape))
    }

    /// The root object IDs and ref labels are captured once. Later pages walk
    /// the same commits even if an external process moves or removes a branch.
    pub fn commit_graph(
        &mut self,
        workspace_id: &str,
        snapshot_id: Option<&str>,
        offset: usize,
        scope: &str,
    ) -> Result<CommitGraphPage> {
        let object_scope =
            [40, 64].contains(&scope.len()) && scope.bytes().all(|b| b.is_ascii_hexdigit());
        let ref_scope = scope.starts_with("refs/heads/") || scope.starts_with("refs/remotes/");
        if (!object_scope && !ref_scope && !["all", "current"].contains(&scope)) || offset > 100_000
        {
            return Err(Error::new(
                "GRAPH_RANGE",
                "请选择有效的历史范围。",
                "Invalid graph range",
            ));
        }
        let workspace = self.store.workspace(workspace_id)?;
        let git = self.git()?;
        let id = if let Some(id) = snapshot_id {
            id.to_owned()
        } else {
            if offset != 0 {
                return Err(Error::new(
                    "GRAPH_SNAPSHOT",
                    "请重新加载提交图。",
                    "First page must start at zero",
                ));
            }
            let before = graph_refs(&git, &workspace)?;
            let shape = shape_from_refs(&workspace, &before)?;
            if shape.rewritten {
                return Err(Error::new(
                    "GRAPH_REWRITTEN_HISTORY",
                    "此仓库启用了 Git replace 或 grafts，请在外部 Git 核对替换后的历史。",
                    "Rewritten ancestry is not supported by the graph",
                ));
            }
            let head = git.head(&workspace)?;
            let branch = graph_branch(&git, &workspace)?;
            let GraphRefs {
                branches,
                labels,
                tips,
            } = parse_graph_refs(
                &git::text(before.clone())?,
                branch.as_deref(),
                head.as_deref(),
                scope,
            )?;
            let shallow =
                git::text(git.query(&workspace, &["rev-parse", "--is-shallow-repository"])?)?
                    .trim()
                    == "true";
            if before != graph_refs(&git, &workspace)?
                || head != git.head(&workspace)?
                || branch != graph_branch(&git, &workspace)?
            {
                return Err(Error::new(
                    "GRAPH_CHANGED",
                    "读取期间引用发生变化，请刷新提交图。",
                    "References changed during capture",
                ));
            }
            let id = uuid::Uuid::new_v4().to_string();
            if self.graphs.len() == 4 {
                self.graphs.pop_front();
            }
            self.graphs.push_back(GraphSnapshot {
                id: id.clone(),
                version: graph_version(
                    &before,
                    head.as_deref().unwrap_or_default(),
                    branch.as_deref().unwrap_or_default(),
                    &shape,
                ),
                workspace_id: workspace_id.into(),
                scope: scope.into(),
                tips,
                labels,
                branches,
                head,
                captured_at: now(),
                shallow,
                source_shape: shape.fingerprint,
                boundaries: shape.boundaries,
                ordered: None,
            });
            id
        };
        let snapshot = self
            .graphs
            .iter_mut()
            .find(|s| s.id == id && s.workspace_id == workspace_id && s.scope == scope)
            .ok_or_else(|| {
                Error::new(
                    "GRAPH_SNAPSHOT",
                    "此历史快照已释放，请刷新提交图。",
                    "Graph snapshot unavailable",
                )
            })?;
        if graph_shape(&git, &workspace)?.fingerprint != snapshot.source_shape {
            return Err(shape_changed());
        }
        crate::check_read_cancellation()?;
        let cached = snapshot
            .ordered
            .as_ref()
            .and_then(|chunk| chunk.page(offset));
        let mut refill = None;
        let (mut commits, has_more) = if let Some(page) = cached {
            page
        } else {
            let skip = format!("--skip={offset}");
            let read = |count: usize, limit: Option<usize>| {
                let count = format!("--max-count={count}");
                // 固定快照通过标准输入传递，不受系统命令行长度限制。
                let mut command = git.command(&workspace)?;
                command.args([
                    "log",
                    "--no-show-signature",
                    "--no-decorate",
                    "--topo-order",
                    "-z",
                    &skip,
                    &count,
                    FORMAT,
                    "--stdin",
                    "--",
                ]);
                let timeout = std::time::Duration::from_secs(20);
                let input = Some(snapshot.tips.as_slice());
                crate::process::checked(match limit {
                    Some(limit) => crate::process::run_diff(command, input, timeout, limit)?,
                    None => crate::process::run(command, input, timeout)?,
                })
            };
            let (commits, count) = if snapshot.tips.is_empty() {
                (Vec::new(), CHUNK + 1)
            } else {
                let (raw, count) = match read(CHUNK + 1, Some(CHUNK_BYTES)) {
                    Ok(raw) => (raw, CHUNK + 1),
                    Err(error) if error.code == "DIFF_OUTPUT_LIMIT" => {
                        (read(PAGE + 1, None)?, PAGE + 1)
                    }
                    Err(error) => return Err(error),
                };
                match parse_commits(&raw) {
                    Ok(commits) => (commits, count),
                    // Prefetch must not expose an encoding/parse failure from
                    // a later page before the user reaches it.
                    Err(_) if count > PAGE + 1 => {
                        (parse_commits(&read(PAGE + 1, None)?)?, PAGE + 1)
                    }
                    Err(error) => return Err(error),
                }
            };
            let chunk = GraphChunk {
                offset,
                complete: commits.len() < count,
                commits,
            };
            let page = chunk
                .page(offset)
                .expect("A fresh chunk contains the requested page");
            // One ordered refill per ten pages, under the same captured tips.
            // Oversized subjects fall back to uncached reads without weakening
            // the process-output bound or retaining an oversized snapshot.
            refill = (chunk.retained_bytes() <= CHUNK_BYTES).then_some(chunk);
            page
        };
        if graph_shape(&git, &workspace)?.fingerprint != snapshot.source_shape {
            return Err(shape_changed());
        }
        if let Some(chunk) = refill {
            snapshot.ordered = Some(chunk);
        }
        for commit in &mut commits {
            commit.boundary = snapshot
                .boundaries
                .contains(&commit.oid)
                .then(|| "shallow".into());
            commit.refs = snapshot
                .labels
                .get(&commit.oid)
                .map(|labels| labels.join(", "))
                .unwrap_or_default();
        }
        Ok(CommitGraphPage {
            snapshot_id: id,
            graph_version: snapshot.version.clone(),
            workspace_id: workspace_id.into(),
            scope: scope.into(),
            commits,
            branches: snapshot.branches.clone(),
            head: snapshot.head.clone(),
            offset,
            has_more,
            captured_at: snapshot.captured_at,
            shallow: snapshot.shallow,
        })
    }

    pub fn graph_commit_diff(
        &self,
        workspace_id: &str,
        snapshot_id: &str,
        oid: &str,
        parent: usize,
    ) -> Result<String> {
        let snapshot = self
            .graphs
            .iter()
            .find(|snapshot| snapshot.id == snapshot_id && snapshot.workspace_id == workspace_id)
            .ok_or_else(|| {
                Error::new(
                    "GRAPH_SNAPSHOT",
                    "此历史快照已释放，请刷新提交图。",
                    "Graph snapshot unavailable",
                )
            })?;
        let workspace = self.store.workspace(workspace_id)?;
        let git = self.git()?;
        if graph_shape(&git, &workspace)?.fingerprint != snapshot.source_shape {
            return Err(shape_changed());
        }
        if snapshot.boundaries.contains(oid) {
            return Err(Error::new(
                "GRAPH_SHALLOW_BOUNDARY",
                "此提交处于浅克隆边界，无法确认父版本，不能按根提交与空树比较。",
                "Parent history is unavailable at the shallow boundary",
            ));
        }
        let patch = self.commit_diff(workspace_id, oid, parent)?;
        if graph_shape(&git, &workspace)?.fingerprint != snapshot.source_shape {
            return Err(shape_changed());
        }
        Ok(patch)
    }
}

// --short 遇到同名标签会返回 heads/main，不能用于标识当前分支。
fn graph_branch(git: &git::Git, workspace: &Workspace) -> Result<Option<String>> {
    let output = git.raw(
        Path::new(&workspace.path),
        &["symbolic-ref", "--quiet", "HEAD"],
    )?;
    if output.code == 1 {
        return Ok(None);
    }
    let name = git::text(crate::process::checked(output)?)?;
    let name = name.trim_end();
    Ok(Some(
        name.strip_prefix("refs/heads/").unwrap_or(name).into(),
    ))
}

// 一次读取同时固定分支、标签和起点；解引用行保留多层附注标签的最终目标。
fn graph_refs(git: &git::Git, workspace: &Workspace) -> Result<Vec<u8>> {
    let output = git.raw(
        Path::new(&workspace.path),
        &[
            "--no-replace-objects",
            "show-ref",
            "--head",
            "--dereference",
        ],
    )?;
    if output.code == 1 && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(Vec::new());
    }
    crate::process::checked(output)
}

struct GraphRefs {
    labels: BTreeMap<String, Vec<String>>,
    branches: Vec<BranchEntry>,
    tips: Vec<u8>,
}

fn parse_graph_refs(
    text: &str,
    branch: Option<&str>,
    head: Option<&str>,
    scope: &str,
) -> Result<GraphRefs> {
    let mut tips = Vec::new();
    let mut branches = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |oid: &str| -> Result<()> {
        if ![40, 64].contains(&oid.len()) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::new(
                "GRAPH_PARSE",
                "Git 返回了无效的提交 ID。",
                "Invalid revision input",
            ));
        }
        if seen.insert(oid.to_owned()) {
            tips.extend_from_slice(oid.as_bytes());
            tips.push(b'\n');
        }
        Ok(())
    };
    let mut labels = BTreeMap::<String, Vec<String>>::new();
    for (index, line) in text.lines().enumerate() {
        if index >= 16384 {
            return Err(Error::new(
                "GRAPH_REFERENCE_LIMIT",
                "引用过多，无法完整捕获历史标签。",
                "Reference label limit exceeded",
            ));
        }
        let (oid, name) = line.split_once(' ').ok_or_else(|| {
            Error::new(
                "GRAPH_PARSE",
                "无法解析 Git 引用。",
                "Invalid reference record",
            )
        })?;
        let peeled = name.ends_with("^{}");
        let name = name.strip_suffix("^{}").unwrap_or(name);
        let label = if name == "HEAD" {
            branch
                .map(|name| format!("HEAD → {name}"))
                .unwrap_or_else(|| "HEAD".into())
        } else if let Some(tag) = name.strip_prefix("refs/tags/") {
            if scope == "all" && !peeled {
                push(oid)?;
            }
            format!("tag: {tag}")
        } else if let Some(short) = name
            .strip_prefix("refs/heads/")
            .or_else(|| name.strip_prefix("refs/remotes/"))
        {
            let remote = name.starts_with("refs/remotes/");
            let current = !remote && branch == Some(short);
            if !peeled {
                branches.push(BranchEntry {
                    name: short.into(),
                    current,
                    remote,
                    oid: oid.into(),
                });
                if scope == "all" || scope == name {
                    push(oid)?;
                }
            }
            if current {
                continue;
            }
            short.into()
        } else {
            continue;
        };
        let values = labels.entry(oid.into()).or_default();
        if !values.contains(&label) {
            values.push(label);
        }
    }
    match scope {
        "current" | "all" => {
            if let Some(oid) = head {
                push(oid)?;
            }
        }
        name if name.starts_with("refs/") => {}
        oid => push(oid)?,
    }
    if scope.starts_with("refs/") && tips.is_empty() {
        return Err(Error::new(
            "GRAPH_REF_MISSING",
            "所选分支不可读取，请重新选择历史范围。",
            "Selected reference unavailable",
        ));
    }
    Ok(GraphRefs {
        labels,
        branches,
        tips,
    })
}

struct GraphShape {
    fingerprint: String,
    boundaries: HashSet<String>,
    rewritten: bool,
}
fn graph_shape(git: &git::Git, workspace: &Workspace) -> Result<GraphShape> {
    let refs = git.query(
        workspace,
        &[
            "for-each-ref",
            "--format=%(objectname) %(refname)",
            "refs/replace",
        ],
    )?;
    shape_from_refs(workspace, &refs)
}

// 首次捕获和版本检查已有完整引用列表，分页仍单独读取替换引用。
fn shape_from_refs(workspace: &Workspace, refs: &[u8]) -> Result<GraphShape> {
    let replacements = refs
        .split_inclusive(|b| *b == b'\n')
        .filter(|row| {
            row.splitn(2, |b| *b == b' ')
                .nth(1)
                .is_some_and(|name| name.starts_with(b"refs/replace/") || name == b"refs/replace\n")
        })
        .flatten()
        .copied()
        .collect();
    let mut parts = vec![replacements];
    for name in ["shallow", "info/grafts"] {
        match fs::symlink_metadata(Path::new(&workspace.common_dir).join(name)) {
            Ok(_) => parts.push(
                BoundFile::open(Path::new(&workspace.common_dir), name)?
                    .read()?
                    .map(|file| file.bytes)
                    .unwrap_or_default(),
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => parts.push(Vec::new()),
            Err(error) => return Err(error.into()),
        }
    }
    let boundaries = git::text(parts[1].clone())?
        .split_whitespace()
        .map(String::from)
        .collect();
    let rewritten = !parts[0].is_empty()
        || git::text(parts[2].clone())?
            .lines()
            .any(|line| !line.trim().is_empty() && !line.trim().starts_with('#'));
    Ok(GraphShape {
        fingerprint: fingerprint(&parts.iter().map(Vec::as_slice).collect::<Vec<_>>()),
        boundaries,
        rewritten,
    })
}
fn shape_changed() -> Error {
    Error::new(
        "GRAPH_CHANGED",
        "本地历史边界或替换关系已变化，请刷新提交图。",
        "Shallow, graft or replacement state changed",
    )
}

fn parse_commits(bytes: &[u8]) -> Result<Vec<CommitEntry>> {
    let fields: Vec<_> = bytes.split(|byte| *byte == 0).collect();
    let mut commits = Vec::new();
    for row in fields.chunks(5) {
        if row.len() == 1 && row[0].is_empty() {
            continue;
        }
        if row.len() != 5 {
            return Err(Error::new(
                "GRAPH_PARSE",
                "Git 返回的提交数据不完整。",
                "Invalid commit record",
            ));
        }
        let row = row
            .iter()
            .map(|v| git::text(v.to_vec()))
            .collect::<Result<Vec<_>>>()?;
        if ![40, 64].contains(&row[0].len()) || !row[0].bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(Error::new(
                "GRAPH_PARSE",
                "Git 返回了无效的提交 ID。",
                "Invalid object ID",
            ));
        }
        commits.push(CommitEntry {
            oid: row[0].clone(),
            parents: row[1].split_whitespace().map(String::from).collect(),
            author: row[2].clone(),
            date: row[3].clone(),
            subject: row[4].clone(),
            refs: String::new(),
            boundary: None,
        });
    }
    Ok(commits)
}
