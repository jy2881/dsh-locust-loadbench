/**
 * LoadBench Client:右侧栏「压测工作台」面板。
 * 数据桥:同源 GET loadbench/api(宿主 webServer 路由,只读,不写会话日志)。
 * v3:压测前置准备可展开、卡片可展开详情、执行记录·报告(概要+时间序列图)、真实发压机池。
 */
window.__ModuleLoader__.load({
  id: 'dsh-locust-loadbench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const TAB_ID = 'dsh-locust-loadbench/panel';
    const KIND = 'loadbench';
    const TABS = ['概览', '接口', '任务', '执行记录·报告', '环境·数据', '发压机'];

    const line = 'var(--dsw-alias-line-primary, rgba(128,128,128,.25))';
    const fill2 = 'var(--dsw-alias-fill-secondary, rgba(128,128,128,.14))';
    const dim = 'var(--dsw-alias-content-secondary, #8a93a3)';
    const S = {
      root: { display: 'flex', flexDirection: 'column', height: '100%', fontSize: 13 },
      head: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: `1px solid ${line}` },
      select: { flex: 1, minWidth: 0, background: fill2, color: 'inherit', border: `1px solid ${line}`, borderRadius: 7, padding: '4px 8px', fontSize: 12 },
      iconBtn: { border: `1px solid ${line}`, background: 'transparent', color: dim, borderRadius: 7, padding: '3px 9px', cursor: 'pointer', fontSize: 12 },
      nav: { display: 'flex', gap: 2, padding: '8px 10px 0', flexWrap: 'wrap' },
      navBtn: (on) => ({ border: 0, cursor: 'pointer', fontSize: 12, padding: '6px 9px', borderRadius: 7, background: on ? fill2 : 'transparent', color: on ? 'inherit' : dim, fontWeight: on ? 600 : 400 }),
      body: { flex: 1, overflowY: 'auto', padding: 12 },
      card: { background: fill2, border: `1px solid ${line}`, borderRadius: 10, padding: '10px 12px', marginBottom: 9 },
      row: { display: 'flex', alignItems: 'center', gap: 7 },
      grow: { flex: 1 },
      sec: { fontSize: 11, color: dim, letterSpacing: '.5px', margin: '2px 0 8px' },
      tag: { fontSize: 11, color: dim, marginTop: 4, lineHeight: 1.6 },
      num: { fontFamily: 'ui-monospace,Menlo,monospace', fontVariantNumeric: 'tabular-nums', fontSize: 11.5 },
      note: { fontSize: 11, color: dim, marginTop: 8, lineHeight: 1.6 },
      empty: { textAlign: 'center', color: dim, padding: '28px 10px', fontSize: 12, lineHeight: 1.8 },
      detail: { marginTop: 8, paddingTop: 8, borderTop: `1px dashed ${line}`, fontSize: 11.5, lineHeight: 1.8 },
      kv: { display: 'flex', gap: 8, padding: '1px 0' },
      k: { color: dim, minWidth: 64, flexShrink: 0, fontSize: 11 },
    };
    const chip = (color) => ({
      display: 'inline-block', padding: '1px 8px', borderRadius: 20, fontSize: 10.5, whiteSpace: 'nowrap',
      border: `1px solid ${color || line}`, color: color || dim,
    });
    const C = { ok: '#3ecf8e', warn: '#e8b34b', bad: '#ef7a6b', blue: '#5b93ff', purple: '#a78bfa' };
    const dot = (c) => ({ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', marginRight: 5, background: c });
    const STATUS_COLOR = { committed: C.ok, verified: C.blue, validated: C.warn, draft: C.warn, ready: C.ok, generated: C.blue, running: C.ok, stopped: dim, finished: C.ok, failed: C.bad, reported: C.ok, awaiting_approval: C.warn, cancelled: dim };

    const metricText = (m) => `${m.type} · ${m.name}`;
    const OUTPUT_METRIC_LABELS = {
      rps: 'RPS', request_count: '请求数', success_count: '成功数',
      success_rate: '成功率', failure_rate: '失败率', failure_count: '失败数',
      avg_latency: '平均延迟', p50_latency: 'P50 延迟', p95_latency: 'P95 延迟', p99_latency: 'P99 延迟',
      http_4xx_rate: 'HTTP 4xx 错误占比',
    };
    const outputMetricText = (key) => OUTPUT_METRIC_LABELS[key] || key;
    const metricSummary = (keys) => {
      if (!keys || !keys.length) return '输出指标:待脚本生成后识别';
      const standard = ['rps', 'request_count', 'success_rate', 'failure_rate', 'avg_latency', 'p50_latency', 'p95_latency', 'p99_latency'];
      if (standard.every((k) => keys.includes(k))) return '输出指标:RPS · 请求数 · 成功率 · 失败率 · 平均延迟 · P50/P95/P99';
      return `输出指标:${keys.slice(0, 5).map(outputMetricText).join(' · ')}${keys.length > 5 ? ` · +${keys.length - 5} 项` : ''}`;
    };

    const fmtT = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '—');
    const fmtDur = (s) => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`);

    function Chip({ text, color }) { return h('span', { style: chip(color) }, String(text ?? '')); }
    function Row({ children, style }) { return h('div', { style: { ...S.row, ...style } }, children); }
    function Tag({ children }) { return h('div', { style: S.tag }, children); }
    function Empty({ children }) { return h('div', { style: S.empty }, children); }
    function KV({ k, v }) { return h('div', { style: S.kv }, h('span', { style: S.k }, k), h('span', { style: { wordBreak: 'break-all' } }, typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v))); }

    /** 工程内文件的预览地址(宿主 /loadbench/file 路由,白名单)。 */
    const rawUrl = (pid, rel) => `loadbench/file?project_id=${encodeURIComponent(pid)}&rel=${encodeURIComponent(rel)}`;
    const fmtSize = (n) => (n == null ? '—'
      : n < 1024 ? `${n}B`
        : n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB`
          : `${(n / 1024).toFixed(1)}KB`);
    const KIND_LABEL = { csv: 'CSV 表格', image: '图片', video: '视频', dir: '目录', json: 'JSON', text: '文本', file: '文件' };

    /** 绝对路径 + 一键复制。 */
    function CopyPath({ label, value }) {
      const [done, setDone] = React.useState(false);
      const copy = async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch { setDone(false); }
      };
      return h('div', { style: { ...S.kv, alignItems: 'flex-start' } },
        h('span', { style: S.k }, label),
        h('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-all', fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 10.5, lineHeight: 1.6 } }, value),
        h('button', { style: { ...S.iconBtn, padding: '0 6px', fontSize: 10, flexShrink: 0 }, onClick: copy, title: '复制路径' }, done ? '已复制' : '复制'));
    }

    /** 可展开卡片:header 点击切换,detail 为展开内容。 */
    function Expando({ head, detail, summary, defaultOpen }) {
      const [open, setOpen] = React.useState(!!defaultOpen);
      return h('div', { style: { ...S.card, cursor: detail ? 'pointer' : 'default' }, onClick: () => detail && setOpen(!open) },
        h(Row, null, head,
          detail ? h('span', { style: { color: dim, fontSize: 10, marginLeft: 4 } }, open ? '▾' : '▸') : null),
        summary ? h('div', { style: { ...S.tag, marginTop: 4 } }, summary) : null,
        open && detail ? h('div', { style: S.detail, onClick: (e) => e.stopPropagation() }, detail) : null);
    }

    /** 迷你时间序列图(rps / p95 双线,各自归一)。 */
    function MiniChart({ series, w = 300, ht = 64 }) {
      if (!series || series.length < 2) return h('div', { style: { fontSize: 10.5, color: dim } }, '数据点不足');
      const W = 100, H = 36;
      const maxR = Math.max(...series.map((p) => p.rps), 1);
      const maxP = Math.max(...series.map((p) => p.p95), 1);
      const pt = (v, max, i) => `${(i / (series.length - 1)) * W},${H - 3 - (v / max) * (H - 8)}`;
      const rpsPts = series.map((p, i) => pt(p.rps, maxR, i)).join(' ');
      const p95Pts = series.map((p, i) => pt(p.p95, maxP, i)).join(' ');
      return h('div', null,
        h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: ht, display: 'block' } },
          h('polyline', { points: rpsPts, fill: 'none', stroke: C.ok, strokeWidth: 1.4 }),
          h('polyline', { points: p95Pts, fill: 'none', stroke: C.blue, strokeWidth: 1.2, strokeDasharray: '3 2' })),
        h('div', { style: { display: 'flex', gap: 10, fontSize: 10, color: dim } },
          h('span', null, h('i', { style: { display: 'inline-block', width: 9, height: 2, background: C.ok, marginRight: 4, verticalAlign: 'middle' } }), `RPS 峰值 ${maxR.toFixed(1)}`),
          h('span', null, h('i', { style: { display: 'inline-block', width: 9, height: 2, background: C.blue, marginRight: 4, verticalAlign: 'middle' } }), `P95 峰值 ${maxP}ms`)));
    }

    /* ---------- 面板 ---------- */
    function Panel({ exec, execPost }) {
      const [projects, setProjects] = React.useState(null);
      const [pid, setPid] = React.useState('');
      const [tab, setTab] = React.useState('概览');
      const [data, setData] = React.useState(null);
      const [err, setErr] = React.useState('');
      const [runSel, setRunSel] = React.useState(null);
      const [report, setReport] = React.useState(null);

      const load = React.useCallback(async (action, args) => {
        setErr('');
        try {
          const r = await exec(action, args);
          if (!r || r.ok === false) { setErr((r && r.message) || '查询失败'); return null; }
          return r;
        } catch (e) { setErr(String(e && e.message || e)); return null; }
      }, [exec]);

      React.useEffect(() => {
        let dead = false;
        (async () => {
          const r = await load('projects');
          if (dead || !r) return;
          const list = r.projects || [];
          setProjects(list);
          // 恢复上次选择的工程(localStorage),否则取第一个
          let saved = null;
          try { saved = localStorage.getItem('loadbench.pid'); } catch { /* 无存储 */ }
          const pick = list.find((p) => p.id === saved) || list[0];
          if (pick) setPid((cur) => cur || pick.id);
        })();
        return () => { dead = true; };
      }, [load]);

      // 记住工程选择
      React.useEffect(() => {
        if (pid) { try { localStorage.setItem('loadbench.pid', pid); } catch { /* ignore */ } }
      }, [pid]);

      const refresh = React.useCallback(async () => {
        if (!pid) return;
        setData(null);
        if (tab === '概览') {
          const [ov, apis, tasks, envs, dat] = await Promise.all([
            load('overview', { project_id: pid }), load('apis', { project_id: pid }),
            load('tasks', { project_id: pid }), load('envs', { project_id: pid }), load('data', { project_id: pid }),
          ]);
          setData({ ov, apis: apis && apis.apis, tasks: tasks && tasks.tasks, envs: envs && envs.envs, data: dat && dat.data });
        } else if (tab === '接口') setData(await load('apis', { project_id: pid }));
        else if (tab === '任务') setData(await load('tasks', { project_id: pid }));
        else if (tab === '执行记录·报告') { setRunSel(null); setReport(null); setData(await load('runs', { project_id: pid })); }
        else if (tab === '环境·数据') {
          const [e, d] = await Promise.all([load('envs', { project_id: pid }), load('data', { project_id: pid })]);
          setData({
            envs: e && e.envs,
            data: d && d.data,
            machine: (d && d.machine) || (e && e.machine),
            data_dir: d && d.data_dir,
            source_file: e && e.source_file,
          });
        } else if (tab === '发压机') setData(await load('machines'));
      }, [pid, tab, load]);

      React.useEffect(() => { refresh(); }, [refresh]);

      // 报告(进入详情 + running 时 3s 轮询)
      React.useEffect(() => {
        if (!runSel) return undefined;
        let dead = false; let t = null;
        const tick = async () => {
          const r = await load('report', { project_id: pid, run_id: runSel });
          if (dead || !r) return;
          setReport(r);
          if (r.run && r.run.status !== 'running' && t) { clearInterval(t); t = null; }
        };
        tick();
        t = setInterval(tick, 3000);
        return () => { dead = true; if (t) clearInterval(t); };
      }, [runSel, pid, load]);

      /* ----- 概览(压测前置准备,可展开) ----- */
      function overviewView() {
        if (!data || !data.ov) return h(Empty, null, '加载中…');
        const { ov } = data;
        const details = {
          环境: (data.envs || []).map((e) => h(KV, { key: e.name, k: e.name, v: `${e.base_url}${e.production ? '(生产)' : ''}` })),
          接口: (data.apis || []).map((a) => h(KV, { key: a.id, k: a.id, v: `${a.method || a.protocol} ${a.path} · ${a.status}` })),
          任务: (data.tasks || []).map((t) => h(KV, { key: t.id, k: t.id, v: `${t.status} · ${(t.apis || []).join('→') || t.description || ''}` })),
          数据: (data.data || []).length ? (data.data || []).map((d) => h(KV, { key: d.name, k: d.name, v: d.rows != null ? `${d.rows} 行` : (d.dir ? '目录' : `${((d.size || 0) / 1024).toFixed(1)}KB`) })) : [h(KV, { key: 'e', k: 'data/', v: '空(纯随机参数可忽略)' })],
        };
        return h(React.Fragment, null,
          h('div', { style: S.sec }, '压测前置准备'),
          (ov.readiness || []).map((r) => h(Expando, {
            key: r.item,
            head: [h('span', { key: 'd', style: { ...S.tag, marginTop: 0 } }, h('span', { style: dot(r.ok ? C.ok : C.warn) }), r.item),
              h('span', { key: 'g', style: S.grow }),
              h('span', { key: 's', style: { fontSize: 11, color: r.ok ? C.ok : C.warn } }, r.detail)],
            detail: details[r.item],
          })),
          h('div', { style: S.note }, ov.runnable ? '✓ 已满足执行条件(环境+接口+任务)' : '完成环境、接口、任务后即可执行压测'),
          h('div', { style: { ...S.sec, marginTop: 12 } }, '最近执行'),
          (ov.recentRuns || []).length === 0 ? h(Empty, null, '暂无执行记录')
            : ov.recentRuns.map((r) => h('div', { key: r.id, style: { ...S.card, cursor: 'pointer' }, onClick: () => { setTab('执行记录·报告'); setRunSel(r.id); } },
              h(Row, null, h(Chip, { text: r.task || '-', color: C.blue }),
                h(Chip, { text: typeof r.env === 'string' ? r.env : '-' }),
                h('span', { style: S.grow }), h('span', { style: S.num }, r.id)),
              h(Tag, null, '状态:', h(Chip, { text: r.status, color: STATUS_COLOR[r.status] })))));
      }

      /* ----- 接口(卡片可展开) ----- */
      function apisView() {
        if (!data) return h(Empty, null, '加载中…');
        const apis = data.apis || [];
        if (apis.length === 0) return h(Empty, null, '接口库为空', h('br'), '在对话中说「录入接口」开始(支持 curl / Swagger / Markdown)');
        return h(React.Fragment, null, apis.map((a) => h(Expando, {
          key: a.id,
          head: [
            h('span', { key: 'm', style: { fontFamily: 'ui-monospace,Menlo,monospace', fontWeight: 700, fontSize: 10.5, color: a.protocol === 'ws' ? C.purple : C.ok } }, a.method || (a.protocol || '').toUpperCase()),
            h('b', { key: 'p', style: { fontSize: 12 } }, a.path),
            h('span', { key: 'g', style: S.grow }),
            h(Chip, { key: 's', text: a.status, color: STATUS_COLOR[a.status] })],
          detail: [
            h(KV, { key: '1', k: 'id', v: a.id }),
            h(KV, { key: '2', k: '协议', v: a.protocol }),
            h(KV, { key: '3', k: '上报指标', v: (a.metrics || []).map((m) => `${m.type}·${m.name}`).join(', ') || '默认' }),
            h(KV, { key: '4', k: '监控入口', v: a.monitor ? JSON.stringify(a.monitor) : '未登记' }),
          ],
        })));
      }

      /* ----- 任务(卡片可展开) ----- */
      function tasksView() {
        if (!data) return h(Empty, null, '加载中…');
        const tasks = data.tasks || [];
        if (tasks.length === 0) return h(Empty, null, '暂无任务', h('br'), '在对话中说「新建任务」,描述接口编排方式');
        return h(React.Fragment, null, tasks.map((t) => h(Expando, {
          key: t.id,
          head: [h('b', { key: 'i' }, t.id), h('span', { key: 'g', style: S.grow }),
            t.modified ? h(Chip, { key: 'h', text: '人工修改', color: C.warn }) : null,
            h(Chip, { key: 's', text: t.status, color: STATUS_COLOR[t.status] })],
          summary: metricSummary(t.output_metrics),
          detail: [
            h(KV, { key: '0', k: '输出指标', v: (t.output_metrics || []).map(outputMetricText).join(' · ') || '待脚本生成后识别' }),
            h(KV, { key: 'targets', k: '统计对象', v: (t.metrics || []).map(metricText).join(' | ') || '待脚本生成后识别' }),
            h(KV, { key: '1', k: '编排', v: t.description || '—' }),
            h(KV, { key: '2', k: '接口', v: (t.apis || []).join(' → ') || '—' }),
            h(KV, { key: '3', k: '试跑', v: t.last_dry_run ? `${t.last_dry_run.ok ? '✓ 通过' : '✗ 失败'} · ${fmtT(t.last_dry_run.at)}` : '未试跑' }),
            h(KV, { key: '4', k: '脚本', v: t.script ? `${t.script.file} · ${t.script.source}` : '未生成' }),
          ],
        })));
      }

      /* ----- 执行记录·报告 ----- */
      function runsView() {
        if (runSel) return reportView();
        if (!data) return h(Empty, null, '加载中…');
        const runs = data.runs || [];
        if (runs.length === 0) return h(Empty, null, '暂无执行记录', h('br'), '任务 ready 后在对话中说「开始压测」');
        return h(React.Fragment, null, runs.map((r) => h('div', { key: r.id, style: { ...S.card, cursor: 'pointer' }, onClick: () => setRunSel(r.id) },
          h(Row, null, h('span', { style: S.num }, r.id), h('span', { style: S.grow }),
            r.status === 'awaiting_approval'
              ? h('button', {
                style: { ...S.iconBtn, borderColor: C.warn, color: C.warn, fontWeight: 600 },
                onClick: async (e) => {
                  e.stopPropagation();
                  const res = await execPost('approve_run', { project_id: pid, run_id: r.id });
                  if (!res || res.ok === false) setErr((res && res.message) || '批准失败');
                  refresh();
                },
              }, '▶ 批准执行')
              : null,
            h(Chip, { text: r.status, color: STATUS_COLOR[r.status] })),
          h(Tag, null, r.task, ' × ', typeof r.env === 'string' ? r.env : '-',
            r.status === 'awaiting_approval' ? ' · 生产环境待人工批准' : ''))));
      }

      function reportView() {
        if (!report) return h(Empty, null, '报告加载中…');
        const { run, summary, groups } = report;
        const custom = (groups || []).filter((g) => g.custom);
        const std = (groups || []).filter((g) => !g.custom);
        const card = (label, value, sub) => h('div', { key: label, style: { ...S.card, marginBottom: 0, textAlign: 'center', padding: '8px 6px' } },
          h('div', { style: { fontSize: 10, color: dim } }, label),
          h('div', { style: { ...S.num, fontSize: 16, fontWeight: 650 } }, value),
          sub ? h('div', { style: { fontSize: 9.5, color: dim } }, sub) : null);
        const groupCard = (g) => {
          const isRatio = g.metric_kind === 'error_ratio' || g.type === 'HTTP_4XX';
          return h('div', { key: g.type + g.name, style: S.card },
            h(Row, null,
              h('b', { style: { fontSize: 11.5 } }, `${g.type} · ${g.name}`),
              isRatio ? h(Chip, { text: '4xx 错误占比', color: C.bad }) : (g.custom ? h(Chip, { text: '自定义指标', color: C.purple }) : null),
              h('span', { style: S.grow }),
              h('span', { style: S.num }, isRatio ? `${(g.error_rate || 0).toFixed(2)}% 4xx` : `${g.success_rate.toFixed(2)}% 成功`)),
            h('div', { style: { ...S.num, color: dim, fontSize: 10.5, margin: '2px 0 4px', lineHeight: 1.7 } },
              isRatio
                ? `4xx ${g.error_count || 0} / 总请求 ${g.sample_count ?? g.total} · 4xx占比 ${(g.error_rate || 0).toFixed(2)}% · 峰值 ${g.peak_rps.toFixed(1)}/s`
                : `请求 ${g.total} · 失败 ${g.failures} · 失败率 ${(g.failure_rate || 0).toFixed(2)}% · 峰值 ${g.peak_rps.toFixed(1)}/s`,
              h('br'),
              `平均 ${Math.round(g.avg_latency || 0)}ms · P50 ${g.p50 || 0}ms · P95 ${g.p95 || 0}ms · P99 ${g.p99 || 0}ms`),
            h(MiniChart, { series: g.series }));
        };
        return h(React.Fragment, null,
          h(Row, { style: { marginBottom: 9 } },
            h('button', { style: S.iconBtn, onClick: () => { setRunSel(null); setReport(null); } }, '‹ 返回'),
            h('b', { style: { fontSize: 12 } }, `报告 ${runSel}`),
            h('span', { style: S.grow }),
            h(Chip, { text: run.status, color: STATUS_COLOR[run.status] })),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 7, marginBottom: 9 } },
            card('RPS(均值)', summary.avg_rps.toFixed(1), `峰值用户 ${summary.peak_users}`),
            card('成功率', `${summary.success_rate.toFixed(2)}%`),
            card('成功请求', String(summary.success_requests), `总 ${summary.total_requests} · 失败 ${summary.total_failures}`)),
          h('div', { style: S.card },
            h(KV, { k: '任务×环境', v: `${run.task} × ${run.env}` }),
            h(KV, { k: '开始', v: fmtT(summary.started_at) }),
            h(KV, { k: '结束', v: fmtT(summary.finished_at) }),
            h(KV, { k: '时长', v: fmtDur(summary.duration_s) }),
            run.workers && run.workers.length ? h(KV, { k: '发压机', v: run.workers.join(' + ') }) : h(KV, { k: '发压机', v: '本机单机' })),
          h('div', { style: S.card },
            h(Row, null,
              h('b', { style: { fontSize: 12 } }, '产物目录'),
              h('span', { style: S.grow }),
              h(Chip, { text: `${(run.artifacts || []).length} 个文件`, color: dim })),
            run.dir ? h(CopyPath, { label: '路径', value: run.dir }) : null,
            run.remote_dir ? h(CopyPath, { label: '远端', value: run.remote_dir }) : null,
            (run.artifacts || []).length
              ? h('div', { style: { ...S.num, color: dim, fontSize: 10, marginTop: 4, whiteSpace: 'pre-wrap', lineHeight: 1.8, wordBreak: 'break-all' } },
                run.artifacts.map((a) => `${a.name} · ${fmtSize(a.size)}`).join('\n'))
              : null,
            h('div', { style: S.note }, '每次执行独立目录;原始 CSV、report.md 与 run.json 都在这里')),
          report.metric_check ? h('div', { style: S.card },
            h(Row, null,
              h('b', { style: { fontSize: 12 } }, '指标产出核对'),
              h('span', { style: S.grow }),
              h(Chip, {
                text: report.metric_check.ok ? '✓ 声明指标已产出' : '✗ 有指标缺失',
                color: report.metric_check.ok ? C.ok : C.bad,
              })),
            h(Tag, null, `声明 ${report.metric_check.declared.length} 项 · 实测 ${report.metric_check.observed.length} 项`),
            report.metric_check.missing.length
              ? h(Tag, { children: `缺失:${report.metric_check.missing.map(metricText).join(' | ')}` })
              : null,
            report.metric_check.unexpected.length
              ? h(Tag, { children: `额外:${report.metric_check.unexpected.map(metricText).join(' | ')}` })
              : null) : null,
          run.status === 'running' ? h('div', { style: S.note }, '● 执行中,每 3 秒自动刷新') : null,
          h('div', { style: { ...S.sec, marginTop: 4 } }, '接口指标'),
          std.length ? std.map(groupCard) : h(Empty, null, '无'),
          custom.length ? [h('div', { key: 'c', style: S.sec }, '自定义上报指标'), custom.map(groupCard)] : null);
      }

      /* ----- 环境·数据(卡片可展开:元信息 + 绝对路径 + 预览) ----- */
      function envDataView() {
        if (!data) return h(Empty, null, '加载中…');
        const machine = data.machine || '本机';
        const dataPreview = (d) => {
          if (!d.rel) return null;
          if (d.kind === 'image') {
            return h('div', { style: { marginTop: 8 } },
              h('img', {
                src: rawUrl(pid, d.rel), alt: d.name, loading: 'lazy',
                style: { maxWidth: '100%', maxHeight: 200, borderRadius: 6, display: 'block', border: `1px solid ${line}` },
              }));
          }
          if (d.kind === 'video') {
            return h('div', { style: { marginTop: 8 } },
              h('video', {
                src: rawUrl(pid, d.rel), controls: true, preload: 'metadata',
                style: { maxWidth: '100%', maxHeight: 200, borderRadius: 6, display: 'block', border: `1px solid ${line}` },
              }));
          }
          if (d.kind === 'csv' && d.preview) {
            const lines = [d.preview.header.join(','), ...(d.preview.rows || []).map((r) => r.join(','))];
            return h('div', {
              style: {
                marginTop: 8, padding: '6px 8px', borderRadius: 6, border: `1px dashed ${line}`,
                fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 10, color: dim,
                whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.7, maxHeight: 120, overflow: 'auto',
              },
            }, `${lines.join('\n')}\n…`);
          }
          return null;
        };
        return h(React.Fragment, null,
          h('div', { style: S.sec }, '环境'),
          (data.envs || []).length === 0 ? h(Empty, null, '暂无环境') : data.envs.map((e) => h(Expando, {
            key: e.name,
            head: [h('b', { key: 'n' }, e.name), h('span', { key: 'g', style: { ...S.num, ...S.grow, color: dim } }, e.base_url),
              e.production ? h(Chip, { key: 'p', text: '生产·强确认', color: C.bad }) : null],
            detail: [
              h(KV, { key: '1', k: 'base_url', v: e.base_url }),
              h(KV, { key: '2', k: '公共头', v: e.headers && Object.keys(e.headers).length ? JSON.stringify(e.headers) : '无' }),
              h(KV, { key: '3', k: '生产', v: e.production ? '是(执行需界面确认)' : '否' }),
              h(KV, { key: '4', k: '发起机', v: e.machine || machine }),
              data.source_file ? h(CopyPath, { key: '5', label: '存储位置', value: data.source_file }) : null,
            ],
          })),
          h('div', { style: { ...S.sec, marginTop: 12 } }, '数据'),
          data.data_dir ? h('div', { style: { marginBottom: 8 } }, h(CopyPath, { label: '数据目录', value: data.data_dir })) : null,
          (data.data || []).length === 0 ? h(Empty, null, 'data/ 为空') : data.data.map((d) => h(Expando, {
            key: d.name,
            head: [h('b', { key: 'n', style: { wordBreak: 'break-all' } }, d.name), h('span', { key: 'g', style: S.grow }),
              d.kind && d.kind !== 'dir' ? h(Chip, { key: 'k', text: KIND_LABEL[d.kind] || d.kind }) : null,
              h('span', { key: 's', style: S.num }, d.dir ? `${d.files != null ? d.files + ' 个文件' : '目录'}` : `${d.rows != null ? d.rows + ' 行 · ' : ''}${fmtSize(d.size)}`)],
            detail: [
              h(KV, { key: '1', k: '类型', v: KIND_LABEL[d.kind] || (d.dir ? '目录' : '文件') }),
              h(CopyPath, { key: '2', label: '绝对路径', value: d.path }),
              h(KV, { key: '3', k: '所在机器', v: d.machine || machine }),
              h(KV, { key: '4', k: '修改时间', v: fmtT(d.mtime) }),
              d.columns ? h(KV, { key: '5', k: '列', v: d.columns.join(', ') }) : null,
              d.rows != null ? h(KV, { key: '6', k: '行数', v: d.rows }) : null,
              d.rule ? h(KV, { key: '7', k: '取值规则', v: d.rule }) : null,
              dataPreview(d),
            ],
          })),
          h('div', { style: S.note }, `环境/数据存放在 ${machine};预览走本机只读路由,登记与修改在对话中完成`));
      }

      /* ----- 发压机 ----- */
      function machinesView() {
        if (!data) return h(Empty, null, '加载中…');
        const ms = data.machines || [];
        return h(React.Fragment, null,
          ms.length === 0
            ? h(Empty, null, '发压机池为空', h('br'), '在对话中说「添加发压机」,提供名称/地址/SSH 用户')
            : ms.map((m) => h(Expando, {
              key: m.id,
              head: [
                h('span', { key: 'd', style: dot(m.last_test ? (m.last_test.ok ? C.ok : C.bad) : dim) }),
                h('b', { key: 'n' }, m.name),
                h(Chip, { key: 'r', text: m.role }),
                h('span', { key: 'g', style: S.grow }),
                h('span', { key: 'i', style: S.num }, m.image ? '✓ 镜像' : '镜像未分发')],
              detail: [
                h(KV, { key: '1', k: '地址', v: `${m.user}@${m.host}:${m.port}` }),
                h(KV, { key: '2', k: '镜像版本', v: m.image || '未分发(对话中说「分发镜像到 ' + m.name + '」)' }),
                h(KV, { key: '3', k: '最近测试', v: m.last_test ? `${m.last_test.ok ? '✓' : '✗'} ${m.last_test.message} · ${fmtT(m.last_test.at)}` : '未测试' }),
              ],
            })),
          h('div', { style: S.note }, '添加/测试/分发镜像在对话中完成(loadtest_machine);分布式执行时选 worker 即可'));
      }

      const views = { 概览: overviewView, 接口: apisView, 任务: tasksView, '执行记录·报告': runsView, '环境·数据': envDataView, 发压机: machinesView };

      return h('div', { style: S.root },
        h('div', { style: S.head },
          projects === null ? h('span', { style: { fontSize: 12, color: dim } }, '加载工程…')
            : projects.length === 0 ? h('span', { style: { fontSize: 12, color: dim } }, '暂无工程')
              : h('select', { style: S.select, value: pid, onChange: (e) => setPid(e.target.value) },
                projects.map((p) => h('option', { key: p.id, value: p.id }, `${p.name}(${p.id})`))),
          h('button', { style: S.iconBtn, onClick: refresh, title: '刷新' }, '⟳')),
        h('div', { style: S.nav }, TABS.map((n) => h('button', { key: n, style: S.navBtn(tab === n), onClick: () => { setTab(n); } }, n))),
        h('div', { style: S.body },
          err ? h('div', { style: { ...S.card, borderColor: C.bad, color: C.bad, fontSize: 12 } }, err) : null,
          projects !== null && projects.length === 0
            ? h(Empty, null, '还没有压测工程', h('br'), '在对话中说「新建压测工程」开始')
            : h(views[tab])));
    }

    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        const exec = async (_sessionId, action, args) => {
          const u = new URL('loadbench/api', document.baseURI);
          u.searchParams.set('action', action);
          if (args) u.searchParams.set('args', JSON.stringify(args));
          const res = await fetch(u, { headers: { accept: 'application/json' } });
          if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
          return res.json();
        };
        const execPost = async (action, args) => {
          const u = new URL('loadbench/api', document.baseURI);
          const res = await fetch(u, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ action, args }),
          });
          if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
          return res.json();
        };

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: KIND,
          priority: 'extension',
          title: () => '压测工作台',
          guide: [{
            id: 'open',
            order: 40,
            title: () => '压测工作台',
            description: () => '接口压测:录入、编排、执行与报告',
          }],
        }), 'loadbench: tab type');

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
        }, function BoundPanel(props) {
          return h(Panel, {
            exec: (action, args) => exec(props.sessionId, action, args),
            execPost: (action, args) => execPost(action, args),
          });
        }));
      },
    };
  },
});
