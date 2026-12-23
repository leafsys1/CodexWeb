import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache',
  'experiments', 'code', 'logs', 'evidence', 'note', 'notes', 'history',
  '续跑-20261130', 'dist', 'build', 'target', 'uploads',
]);

function stripMdInline(input) {
  return String(input || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^[#>🚀🔄⏳✅❌⚠️🟢🟡🔴📋🎯\-*•·\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(text, max = 180) {
  const s = String(text || '').trim();
  if (s.length <= max) return s;
  return s.slice(0, max - 1).trimEnd() + '…';
}

function detectStatus(raw) {
  const s = String(raw || '');
  if (/已阻塞|硬阻塞|BLOCKED|PAUSED|紧急停|已暂停|FAIL|失败|不放行|回退|待修|冲突/i.test(s) && !/零退化|0\s*失败|无合并冲突|已完成/.test(s)) {
    return 'blocked';
  }
  if (/进行中|RUNNING|推进中|实测中|攻坚|在途|正在|开发中|采集中|验证中|处理中/i.test(s)) {
    return 'running';
  }
  if (/等待社区|待验收|待核|待测|已发布.*等待|待审|待确认|WAITING|PENDING/i.test(s)) {
    return 'review';
  }
  if (/已完成|ALL_PASS|PASS|ADOPTED|ROOF_REACHED|RELEASED|终验通过|关闭任务|验收已完成|已合入|已提交|已通过|completed|done|certified/i.test(s)) {
    return 'done';
  }
  return 'idle';
}

function extractHighlights(text) {
  const head = text.slice(0, 3500);
  const picks = [];
  const seen = new Set();
  const add = (val) => {
    const clean = val.trim();
    if (!clean || clean.length > 36 || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    picks.push(clean);
  };

  // Version tag
  const ver = head.match(/\b(v\d+\.\d+\.\d+(?:-[a-z0-9]+)?)\b/i);
  if (ver) add(ver[1]);

  // Speedup / throughput / PR count
  const tps = head.match(/\b(?:hot32|hot64|cold32|cold64)\s*[=:]\s*`?(\d+(?:\.\d+)?)\s*(?:tok\/s)?/i);
  if (tps) add(`${tps[0].replace(/`/g, '').trim()} tok/s`.replace(/tok\/s tok\/s/i, 'tok/s'));

  const gain = head.match(/([+-]\d+(?:\.\d+)?%)/);
  if (gain) add(gain[1]);

  const speedup = head.match(/\b(\d+\.\d+[×x])\b/);
  if (speedup && !/^0\.0+/.test(speedup[1])) add(speedup[1].replace('x', '×'));

  const pr = head.match(/PR\s*#\d+/i);
  if (pr) add(pr[0].toUpperCase());

  const ratio = head.match(/\b(\d+\/\d+)\s*(?:PASS|通过|晋级|PR|项|阶段)/i);
  if (ratio) add(ratio[0]);

  return picks.slice(0, 3);
}

function extractSessionRefs(text) {
  const refs = new Set();
  const sample = text.slice(0, 12000);
  for (const m of sample.matchAll(/\bses_[A-Za-z0-9_-]{8,32}\b/g)) {
    refs.add(m[0]);
  }
  for (const m of sample.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{3,4}\b/g)) {
    refs.add(m[0]);
  }
  return [...refs].slice(0, 12);
}

function parseResultMarkdown(text) {
  const lines = text.split(/\r?\n/);
  let h1 = '';
  let statusLine = '';
  let nextStep = '';
  let blocker = '';
  const bodyCandidates = [];
  let inNextSection = false;
  let inBlockerSection = false;
  let firstH2 = '';

  for (let i = 0; i < lines.length && i < 160; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;

    if (!h1 && /^#\s+/.test(line)) {
      h1 = stripMdInline(line.replace(/^#+\s*/, ''))
        .replace(/\s*[—\-|｜]\s*(?:当前状态与结论|当前结果|结果记录).*$/i, '')
        .replace(/\s*\(`?results?\.md`?\)\s*/gi, '')
        .trim();
      continue;
    }

    if (/^##\s+/.test(line)) {
      const heading = stripMdInline(line.replace(/^#+\s*/, ''));
      if (!firstH2) firstH2 = heading;
      inNextSection = /下一步|后续|待办|next/i.test(heading);
      inBlockerSection = /阻塞|未决|风险|问题|blocker/i.test(heading);
      if (!statusLine && /[·｜|].*(?:进行中|已完成|已发布|等待|阻塞|通过|失败)/.test(heading)) {
        statusLine = heading;
      }
      continue;
    }

    // Bullet metadata: - **当前状态**：...
    const statusBullet = line.match(/^[-*]\s*\*{0,2}(?:当前状态|状态|工作流状态|当前阶段|当前结论)\*{0,2}\s*[:：]\s*(.+)$/);
    if (statusBullet && !statusLine) {
      statusLine = stripMdInline(statusBullet[1]);
      continue;
    }

    // Table row: | **当前所处状态** | ... |
    const tableStatus = line.match(/^\|\s*\*{0,2}(?:当前所处状态|当前状态|状态)\*{0,2}\s*\|\s*([^|]+)\|/);
    if (tableStatus && !statusLine) {
      statusLine = stripMdInline(tableStatus[1]);
      continue;
    }

    const nextBullet = line.match(/^[-*]\s*\*{0,2}(?:下一步|后续计划|下一步可立即执行)\*{0,2}\s*[:：]\s*(.+)$/);
    if (nextBullet && !nextStep) {
      nextStep = stripMdInline(nextBullet[1]);
      continue;
    }
    const tableNext = line.match(/^\|\s*\*{0,2}(?:下一步|下一步可立即执行)\*{0,2}\s*\|\s*([^|]+)\|/);
    if (tableNext && !nextStep) {
      nextStep = stripMdInline(tableNext[1]);
      continue;
    }

    const blockerBullet = line.match(/^[-*]\s*\*{0,2}(?:未决项|阻塞|当前阻塞|未决项或阻塞)\*{0,2}\s*[:：]\s*(.+)$/);
    if (blockerBullet && !blocker) {
      const val = stripMdInline(blockerBullet[1]);
      if (val && !/^(?:无|暂无|none|—|-)$/i.test(val)) blocker = val;
      continue;
    }

    if (inNextSection && !nextStep && (/^(?:\d+[.、]|[-*])\s+/.test(line) || !line.startsWith('|'))) {
      const cleaned = stripMdInline(line.replace(/^(?:\d+[.、]|[-*])\s+/, ''));
      if (cleaned.length >= 6) nextStep = cleaned;
      continue;
    }

    if (inBlockerSection && !blocker && (/^(?:\d+[.、]|[-*])\s+/.test(line) || !line.startsWith('|'))) {
      const cleaned = stripMdInline(line.replace(/^(?:\d+[.、]|[-*])\s+/, ''));
      if (cleaned.length >= 6 && !/^(?:无|暂无)/i.test(cleaned)) blocker = cleaned;
      continue;
    }

    // Collect clean prose paragraphs for summary fallback
    if (
      !line.startsWith('|') &&
      !line.startsWith('---') &&
      !line.startsWith('```') &&
      !line.startsWith('>') &&
      !/^[-*]\s*\*{0,2}(?:任务编号|任务 ID|工作流|唯一实验数据库|主控文件|起跑线保护|远端隔离|审核仓库|审核账号|完成时间|详细过程|模型与框架)\*{0,2}\s*[:：]/.test(line)
    ) {
      const cleaned = stripMdInline(line.replace(/^(?:\d+[.、]|[-*])\s+/, ''));
      if (cleaned.length >= 16) bodyCandidates.push(cleaned);
    }
  }

  const statusText = truncate(statusLine || firstH2 || bodyCandidates[0] || '', 140);
  const summaryParts = [];
  if (statusLine) summaryParts.push(statusLine);
  for (const cand of bodyCandidates) {
    if (summaryParts.join(' ').length >= 150) break;
    if (!statusLine || !statusLine.includes(cand.slice(0, 20))) {
      summaryParts.push(cand);
    }
  }
  const summary = truncate(summaryParts.join(' '), 210);
  const status = detectStatus(statusLine || firstH2 || summary);
  const highlights = extractHighlights(text);

  return {
    title: h1,
    status,
    statusText,
    summary,
    highlights,
    nextStep: nextStep ? truncate(nextStep, 140) : null,
    blocker: blocker ? truncate(blocker, 140) : null,
  };
}

function parseResearchMarkdown(text) {
  const lines = text.split(/\r?\n/);
  let h1 = '';
  const sections = [];
  let current = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!h1 && /^#\s+/.test(line)) {
      h1 = stripMdInline(line.replace(/^#+\s*/, '')).replace(/[:：]\s*研究记录.*$/, '').trim();
      continue;
    }
    if (/^##\s+/.test(line)) {
      const heading = stripMdInline(line.replace(/^#+\s*/, ''));
      if (heading) {
        current = { heading, snippet: '' };
        sections.push(current);
      }
      continue;
    }
    if (current && !current.snippet && !line.startsWith('|') && !line.startsWith('```') && !line.startsWith('---')) {
      const cleaned = stripMdInline(line.replace(/^(?:\d+[.、]|[-*])\s+/, ''));
      if (cleaned.length >= 12) current.snippet = truncate(cleaned, 150);
    }
  }

  // Determine chronological order: check if first heading date > last heading date (newest-first vs oldest-first)
  let latest = null;
  let recentMilestones = [];
  if (sections.length > 0) {
    const firstDate = sections[0].heading.match(/20\d{2}-\d{2}-\d{2}/)?.[0] || '';
    const lastDate = sections[sections.length - 1].heading.match(/20\d{2}-\d{2}-\d{2}/)?.[0] || '';
    const newestFirst = firstDate && lastDate && firstDate > lastDate;
    const ordered = newestFirst ? sections : [...sections].reverse();
    latest = ordered[0];
    recentMilestones = ordered.slice(0, 5).map((s) => ({
      heading: truncate(s.heading, 90),
      snippet: s.snippet,
    }));
  }

  let fallbackSummary = '';
  if (!latest) {
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('---')) continue;
      const cleaned = stripMdInline(line.replace(/^[-*]\s+/, ''));
      if (cleaned.length >= 16 && !/当前状态只维护在|整理时将过程/.test(cleaned)) {
        fallbackSummary = truncate(cleaned, 160);
        break;
      }
    }
  }

  return {
    title: h1,
    milestoneCount: sections.length,
    latestHeading: latest ? truncate(latest.heading, 90) : null,
    latestSnippet: latest ? (latest.snippet || null) : (fallbackSummary || null),
    milestones: recentMilestones,
  };
}

function deriveProjectGroup(relFromProjects) {
  const parts = relFromProjects.split('/');
  // Find `tasks` or `workflows` marker to split project vs taskId
  const markerIdx = parts.findIndex((p) => p === 'tasks' || p === 'workflows');
  if (markerIdx > 0) {
    const projectParts = parts.slice(0, markerIdx);
    const taskParts = parts.slice(markerIdx + 1);
    return {
      projectRel: `projects/${projectParts.join('/')}`,
      projectName: projectParts.join(' / '),
      topProject: projectParts[0],
      taskId: taskParts.join('/'),
    };
  }
  const projectParts = parts.slice(0, -1);
  return {
    projectRel: projectParts.length ? `projects/${projectParts.join('/')}` : 'projects',
    projectName: projectParts.length ? projectParts.join(' / ') : parts[0],
    topProject: parts[0],
    taskId: parts[parts.length - 1] || relFromProjects,
  };
}

let cached = { at: 0, payload: null };

export function scanWorkspaceProgress(workspaceRoot, { force = false } = {}) {
  const now = Date.now();
  if (!force && cached.payload && now - cached.at < 8000) {
    return cached.payload;
  }

  const projectsRoot = path.join(workspaceRoot, 'projects');
  const tasks = [];
  if (!fs.existsSync(projectsRoot) || !fs.realpathSync(projectsRoot).startsWith(fs.realpathSync(workspaceRoot) + path.sep)) {
    return { scannedAt: now, total: 0, projects: [], tasks: [] };
  }

  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const fileNames = new Set();
    const subdirs = [];
    for (const ent of entries) {
      if (ent.isFile()) fileNames.add(ent.name);
      else if (ent.isDirectory() && !SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) {
        subdirs.push(ent.name);
      }
    }

    const resultFile = fileNames.has('result.md')
      ? 'result.md'
      : fileNames.has('results.md')
        ? 'results.md'
        : null;
    const researchFile = fileNames.has('research.md') ? 'research.md' : null;

    if (resultFile || researchFile) {
      const relFromProjects = path.relative(projectsRoot, dir).split(path.sep).join('/');
      const relFromWs = `projects/${relFromProjects}`;
      const meta = deriveProjectGroup(relFromProjects);

      let resultText = '';
      let resultMtime = 0;
      let resultSize = 0;
      if (resultFile) {
        const full = path.join(dir, resultFile);
        try {
          const st = fs.statSync(full);
          resultMtime = Math.round(st.mtimeMs);
          resultSize = st.size;
          resultText = fs.readFileSync(full, 'utf8').slice(0, 48000);
        } catch { /* ignore */ }
      }

      let researchText = '';
      let researchMtime = 0;
      let researchSize = 0;
      if (researchFile) {
        const full = path.join(dir, researchFile);
        try {
          const st = fs.statSync(full);
          researchMtime = Math.round(st.mtimeMs);
          researchSize = st.size;
          researchText = fs.readFileSync(full, 'utf8').slice(0, 64000);
        } catch { /* ignore */ }
      }

      const parsedResult = resultText ? parseResultMarkdown(resultText) : null;
      const parsedResearch = researchText ? parseResearchMarkdown(researchText) : null;
      const updatedAt = Math.max(resultMtime, researchMtime);
      const sessionRefs = extractSessionRefs(`${resultText}\n${researchText}`);

      tasks.push({
        id: relFromWs,
        taskId: meta.taskId,
        title: parsedResult?.title || parsedResearch?.title || meta.taskId,
        projectRel: meta.projectRel,
        projectName: meta.projectName,
        topProject: meta.topProject,
        dirRel: relFromWs,
        status: parsedResult?.status || 'idle',
        statusText: parsedResult?.statusText || '',
        resultSummary: parsedResult?.summary || '',
        highlights: parsedResult?.highlights || [],
        nextStep: parsedResult?.nextStep || null,
        blocker: parsedResult?.blocker || null,
        resultPath: resultFile ? `${relFromWs}/${resultFile}` : null,
        resultUpdatedAt: resultMtime || null,
        resultBytes: resultSize,
        researchPath: researchFile ? `${relFromWs}/${researchFile}` : null,
        researchUpdatedAt: researchMtime || null,
        researchBytes: researchSize,
        researchMilestones: parsedResearch?.milestoneCount || 0,
        researchLatestHeading: parsedResearch?.latestHeading || null,
        researchLatestSnippet: parsedResearch?.latestSnippet || null,
        milestones: parsedResearch?.milestones || [],
        sessionRefs,
        updatedAt,
      });
    }

    for (const sub of subdirs) {
      walk(path.join(dir, sub), depth + 1);
    }
  };

  walk(projectsRoot, 0);
  tasks.sort((a, b) => b.updatedAt - a.updatedAt);

  const projectMap = new Map();
  for (const t of tasks) {
    let entry = projectMap.get(t.projectRel);
    if (!entry) {
      entry = {
        rel: t.projectRel,
        name: t.projectName,
        topProject: t.topProject,
        count: 0,
        runningCount: 0,
        blockedCount: 0,
        doneCount: 0,
        latestAt: 0,
      };
      projectMap.set(t.projectRel, entry);
    }
    entry.count += 1;
    if (t.status === 'running') entry.runningCount += 1;
    if (t.status === 'blocked') entry.blockedCount += 1;
    if (t.status === 'done') entry.doneCount += 1;
    if (t.updatedAt > entry.latestAt) entry.latestAt = t.updatedAt;
  }

  const projects = [...projectMap.values()].sort((a, b) => b.latestAt - a.latestAt);
  const payload = {
    ok: true,
    scannedAt: now,
    total: tasks.length,
    projects,
    tasks,
  };
  cached = { at: now, payload };
  return payload;
}

export function readProgressDoc(workspaceRoot, relPath) {
  const raw = String(relPath || '').trim().replace(/^\/+/, '');
  if (!raw || !raw.startsWith('projects/') || !/\.md$/i.test(raw)) {
    throw Object.assign(new Error('Invalid markdown document path'), { status: 400, code: 'invalid_path' });
  }
  const abs = path.resolve(workspaceRoot, raw);
  const projectsRoot = path.resolve(workspaceRoot, 'projects');
  if (!abs.startsWith(projectsRoot + path.sep)) {
    throw Object.assign(new Error('Path outside projects root'), { status: 403, code: 'path_outside_workspace' });
  }
  if (!fs.existsSync(abs) || !fs.realpathSync(abs).startsWith(fs.realpathSync(workspaceRoot) + path.sep) || !fs.statSync(abs).isFile()) {
    throw Object.assign(new Error('Document not found'), { status: 404, code: 'not_found' });
  }
  const st = fs.statSync(abs);
  const maxBytes = 512 * 1024;
  let text = fs.readFileSync(abs, 'utf8');
  let truncated = false;
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    text = text.slice(0, maxBytes);
    truncated = true;
  }
  return {
    ok: true,
    path: raw,
    updatedAt: Math.round(st.mtimeMs),
    bytes: st.size,
    truncated,
    text,
  };
}
