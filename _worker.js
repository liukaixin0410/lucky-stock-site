// Cloudflare Pages Function（Advanced Mode）：静态资源 + 更新网关。
// 环境变量（Pages 项目 → Settings → Variables and Secrets）：
//   GH_TOKEN     fine-grained PAT，仅本仓库 Actions: read & write
//   GH_REPO      owner/repo，例如 liukaixin0410/lucky-stock
//   UPDATE_KEY   页面「更新数据」时输入的口令（必填，防止陌生人触发）
//   GH_WORKFLOW  工作流文件名，默认 refresh.yml
// 未配置时所有 /api/* 返回明确的 501，不伪造成功。

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/update" || url.pathname === "/api/update-status") {
      return handleUpdate(request, env, url);
    }
    if (url.pathname.startsWith("/api/")) {
      return json({ detail: "托管版无此接口：" + url.pathname }, 404);
    }
    return env.ASSETS.fetch(request);
  }
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function ghHeaders(token) {
  return {
    "Authorization": "Bearer " + token,
    "Accept": "application/vnd.github+json",
    "User-Agent": "lucky-stock-pages",
    "X-GitHub-Api-Version": "2022-11-28"
  };
}

async function handleUpdate(request, env, url) {
  const token = env.GH_TOKEN;
  const repo = env.GH_REPO;
  const updateKey = env.UPDATE_KEY;
  const workflow = env.GH_WORKFLOW || "refresh.yml";

  if (!token || !repo || !updateKey) {
    return json({
      configured: false,
      detail: "更新网关未配置：请在 Pages 项目设置 GH_TOKEN / GH_REPO / UPDATE_KEY 后重试"
    }, 501);
  }
  if (request.headers.get("X-Update-Key") !== updateKey) {
    return json({ detail: "更新口令错误" }, 401);
  }

  const base = "https://api.github.com/repos/" + repo + "/actions/workflows/" + workflow;

  if (request.method === "POST") {
    // 已有运行未结束时拒绝重复触发（GitHub 侧也可见，避免堆积）
    const runsResp = await fetch(base + "/runs?per_page=1", { headers: ghHeaders(token) });
    if (runsResp.ok) {
      const data = await runsResp.json();
      const latest = (data.workflow_runs || [])[0];
      if (latest && ["queued", "in_progress", "requested", "waiting", "pending"].indexOf(latest.status) >= 0) {
        return json({
          accepted: false,
          detail: "已有更新任务在运行，请等待完成",
          run_id: latest.id,
          status: latest.status,
          html_url: latest.html_url
        }, 409);
      }
    }
    const resp = await fetch(base + "/dispatches", {
      method: "POST",
      headers: ghHeaders(token),
      body: JSON.stringify({ ref: url.searchParams.get("ref") || "main" })
    });
    if (resp.status !== 204) {
      const text = (await resp.text()).slice(0, 300);
      return json({ detail: "GitHub 触发失败 HTTP " + resp.status + "：" + text }, 502);
    }
    return json({ accepted: true });
  }

  const runsResp = await fetch(base + "/runs?per_page=1", { headers: ghHeaders(token) });
  if (!runsResp.ok) {
    return json({ detail: "查询 GitHub 运行状态失败 HTTP " + runsResp.status }, 502);
  }
  const data = await runsResp.json();
  const run = (data.workflow_runs || [])[0];
  if (!run) {
    return json({ configured: true, status: "none", conclusion: null, steps: [], current_step: "" });
  }

  let steps = [];
  const jobsResp = await fetch(
    "https://api.github.com/repos/" + repo + "/actions/runs/" + run.id + "/jobs",
    { headers: ghHeaders(token) }
  );
  if (jobsResp.ok) {
    const jobs = await jobsResp.json();
    (jobs.jobs || []).forEach(function (job) {
      (job.steps || []).forEach(function (step) {
        steps.push({ name: step.name, status: step.status, conclusion: step.conclusion });
      });
    });
  }
  const active = steps.filter(function (s) { return s.status === "in_progress"; })[0] ||
                 steps.filter(function (s) { return s.status === "queued"; })[0];

  return json({
    configured: true,
    run_id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    created_at: run.created_at,
    updated_at: run.updated_at,
    html_url: run.html_url,
    current_step: active ? active.name : "",
    steps: steps
  });
}
