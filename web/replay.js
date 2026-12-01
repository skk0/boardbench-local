"use strict";

// Archived events are fetched in bounded segments. This module has no device controls.
const replayPanel = (() => {
  const panel = document.getElementById("replay");
  const PAGE = 250;
  const KEEP_CHECKPOINTS = 12;
  // In a dense interval, a failure stays visible even if many normal messages follow it.
  const eventKinds = [
    { key: "info", label: "普通记录" },
    { key: "ok", label: "连接成功 / 通过" },
    { key: "warn", label: "告警" },
    { key: "fault", label: "错误" },
  ];
  function kindOf(event) {
    if (event.issue_level === "ERROR") return 3;
    if (event.issue_level === "WARN") return 2;
    if (event.boundary === "connect" || event.level === "PASS") return 1;
    return 0;
  }
  panel.innerHTML = `
    <div class="section-title"><i class="ico clock-counter-clockwise" aria-hidden="true"></i><h2>回看记录</h2>
      <details class="rp-help"><summary>使用说明</summary><p>选择一份记录，按时间或按事件回放。可以查找错误、搜索原文，并用日志编号核对当时的设备状态。</p></details>
    </div>
    <div id="rpWorkspace"><nav id="rpHistory" aria-label="历史记录">
      <div class="rp-history-title"><h3>历史记录</h3><span id="rpHistoryCount"></span></div>
      <div id="rpHistoryList"></div>
      <div id="rpHistoryPages" hidden><button id="rpNewer">较新记录</button><button id="rpOlder">较早记录</button></div>
    </nav><div class="rp-detail">
    <div class="rp-toolbar"><label class="rp-run-select">哪次记录<select id="rpRun"></select></label>
      <strong id="rpSelectedRun"></strong>
      <button id="rpReload">载入最新内容</button><button id="rpVcd" title="生成 VCD 文件，可以用 GTKWave 打开看按键的高低电平">导出按键波形</button></div>
    <p id="rpNotice" role="status"></p>
    <div id="rpPlayer" hidden>
      <div class="rp-player">
        <div id="rpInstant" hidden><strong id="rpInstantHeading"></strong>
          <div id="rpInstantEvent"></div></div>
        <div id="rpTimeline">
        <div class="rp-clock"><span class="rp-progress"><span>已回放</span><strong id="rpElapsed"></strong></span><span id="rpTime"></span></div>
        <div class="rp-track"><canvas id="rpDensity" aria-hidden="true"></canvas>
          <input id="rpSeek" type="range" min="0" step="1" aria-label="拖动本段时间轴"></div>
        <div class="rp-axis"><span id="rpFirst"></span><span id="rpMid"></span><span id="rpLast"></span></div>
        <ul class="rp-legend" aria-label="本段事件分布">
          ${eventKinds.map(({ key, label }) => `<li data-kind="${key}"><i aria-hidden="true"></i>${label} <b>0</b></li>`).join("")}
        </ul></div>
        <div id="rpControls" class="rp-controls"><button id="rpPlay" class="primary">播放</button>
          <label class="rp-rate" id="rpRateControl">倍速 <select id="rpRate" aria-label="回放速度">
            <option value="0.5">0.5×</option><option value="1" selected>1×</option>
            <option value="2">2×</option><option value="4">4×</option><option value="8">8×</option>
          </select></label>
          <button id="rpPrevEvent">上一条</button><button id="rpNextEvent">下一条</button>
          <button id="rpNextIssue" aria-controls="rpIssue">查看下一处异常</button>
        </div>
      </div>
      <div class="rp-paging" id="rpPaging"><span id="rpSegment"></span><div id="rpPageButtons">
        <button id="rpFirstPage">回到开头</button><button id="rpPrevPage">上一段</button><button id="rpNextPage">下一段</button>
      </div></div>
      <section class="rp-search" id="rpSearch" aria-label="查找整场日志">
        <form id="rpSearchForm" class="rp-toolbar" role="search">
          <label>在整次记录里找<input id="rpQuery" type="search" maxlength="160" placeholder="要找的文字，或记录编号如 L21"></label>
          <button id="rpFind" type="submit">查找</button>
          <button id="rpFindPrev" type="button" hidden>上一处</button>
        </form>
        <p id="rpSearchStatus" role="status" hidden></p>
        <div id="rpMatches" hidden></div>
        <div class="rp-controls-search">
          <button id="rpPin" hidden title="再找另一条，就能看到两条之间隔了多少毫秒">从这条开始计时</button>
          <span id="rpDelta" hidden></span><button id="rpUnpin" hidden>清除起点</button>
        </div>
      </section>
      <section id="rpIssue" class="rp-issue" hidden>
        <div class="rp-issue-head"><div><h3 id="rpIssueTitle">问题前后发生了什么</h3>
          <p id="rpIssueNote" role="status"></p></div><button id="rpIssueClose">收起</button></div>
        <div id="rpIssueRows"></div>
      </section>
      <div class="rp-columns"><section id="rpPartSection"><h3>当时各部件的状态</h3><div id="rpParts"></div></section>
        <section id="rpLogSection"><div class="rp-log-head"><h3>到这一刻的本段日志</h3>
          <select id="rpFilter" aria-label="筛选回看日志">
            <option value="all">全部事件</option><option value="issues">告警和错误</option>
            ${eventKinds.map(({ key, label }) => `<option value="${key}">${label}</option>`).join("")}
          </select></div><div id="rpLog"></div></section></div>
    </div></div></div>`;
  const node = (id) => panel.querySelector("#rp" + id);
  const legend = [...panel.querySelectorAll(".rp-legend li")];
  const clock = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  });
  const historyDate = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  });
  const HISTORY_PAGE = 12;
  let historyRuns = [], historyStart = 0;
  const firstCheckpoint = () => ({
    after: 0,
    start: null,
    parts: new Map(),
    disconnected: false,
    number: 1,
  });
  let requestNumber = 0,
    visits = 0,
    selected = "",
    requestedRun = null, requestedRef = null;
  let upper,
    origin,
    events = [],
    points = [],
    checkpoints = [],
    segment,
    more = false;
  let cursor = -1,
    position = 0,
    frame = 0,
    anchorTime = 0,
    anchorPosition = 0,
    busy = false;
  let aborter = null,
    exportToken = 0;
  let issueRequest = null,
    lastIssue = null,
    issuesFinished = false;
  const search = createReplaySearch(node, () => ({ run: selected, upper }), eventBlock, pause);
  function clearIssue() {
    if (!issueRequest && lastIssue === null && node("Issue").hidden) return;
    issueRequest?.abort();
    issueRequest = lastIssue = null;
    issuesFinished = false;
    node("Issue").hidden = true;
    node("IssueRows").replaceChildren();
    node("NextIssue").disabled = busy || !events.length;
  }
  async function nextIssue() {
    if (busy || issueRequest || issuesFinished || !events.length) return;
    pause();
    const current = events[cursor];
    const after = lastIssue ?? (current?.issue_level ? current.id - 1 : current?.id) ?? segment.after;
    const controller = (issueRequest = new AbortController());
    node("Issue").hidden = false;
    node("IssueRows").replaceChildren();
    node("IssueTitle").textContent = "异常上下文";
    node("IssueNote").textContent = "正在查找 L" + after + " 之后的错误与告警…";
    setControls();
    try {
      const query = new URLSearchParams({ after, upper });
      const found = await get(
        "/api/replay/" + encodeURIComponent(selected) + "/next-issue?" + query,
        {
          signal: controller.signal,
        },
      );
      if (controller !== issueRequest) return;
      if (!found.event) {
        issuesFinished = true;
        node("IssueNote").textContent =
          "已查到本次回放的末尾，L" + after + " 后没有其他错误或告警。";
        return;
      }
      lastIssue = found.event.id;
      node("IssueTitle").textContent =
        (found.event.issue_level === "WARN" ? "告警" : "错误") +
        " · L" +
        lastIssue;
      const from = events[cursor]?.id ?? segment.after;
      node("IssueNote").textContent =
        "命中时间 " + stamp(found.event.at) + " · 回放光标停在 L" + from;
      const context = (found.context || [found.event]).map((event) => {
        const line = eventBlock(event, false);
        if (event.id === lastIssue) line.classList.add("rp-issue-hit");
        return line;
      });
      const rows = node("IssueRows");
      rows.replaceChildren(...context);
      const hit = rows.querySelector(".rp-issue-hit");
      if (hit) {
        rows.scrollTop +=
          hit.getBoundingClientRect().top -
          rows.getBoundingClientRect().top -
          Math.max(0, (rows.clientHeight - hit.offsetHeight) / 2);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        node("IssueNote").textContent = "查找失败，可重试 · " + error.message;
    } finally {
      if (controller === issueRequest) {
        issueRequest = null;
        setControls();
      }
    }
  }
  function elapsed(ms) {
    const seconds = Math.floor(Math.max(0, ms) / 1000);
    const hms = [
      Math.floor(seconds / 3600),
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ]
      .map((v) => String(v).padStart(2, "0"))
      .join(":");
    if (points.at(-1) - segment.start >= 1000) return hms;
    return hms + "." + String(Math.floor(Math.max(0, ms)) % 1000).padStart(3, "0");
  }
  function stamp(value) {
    return clock.format(new Date(value));
  }
  function pause() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    node("Play").textContent = "播放";
  }
  function setControls() {
    const enabled = !busy && events.length > 0;
    const compact = node("Timeline").hidden;
    const hasPrevious = checkpoints.length > 1 || (segment?.number || 1) > 1;
    node("Play").hidden = node("RateControl").hidden = compact;
    node("PrevEvent").hidden = compact && events.length === 1 && checkpoints.length < 2;
    node("NextEvent").hidden = compact && events.length === 1 && !more;
    node("NextIssue").hidden = compact && !more && !events.some(event => event.issue_level);
    node("Controls").hidden = node("PrevEvent").hidden && node("NextEvent").hidden && node("NextIssue").hidden && compact;
    node("Play").disabled = !enabled;
    node("NextIssue").disabled =
      !enabled || Boolean(issueRequest) || issuesFinished;
    node("Seek").disabled = !enabled || points.at(-1) === segment?.start;
    node("NextEvent").disabled =
      !enabled || (cursor >= events.length - 1 && !more);
    node("PrevEvent").disabled =
      !enabled || (cursor <= 0 && checkpoints.length < 2);
    node("NextPage").disabled = !enabled || !more;
    node("PrevPage").disabled = !enabled || checkpoints.length < 2;
    node("FirstPage").disabled =
      !enabled || (segment?.number === 1 && cursor === 0);
    node("Vcd").disabled = !enabled;
    node("PageButtons").hidden = !hasPrevious && !more;
  }
  function atSegmentStart() {
    return {
      parts: new Map(segment.parts),
      disconnected: segment.disconnected,
    };
  }
  function reduce(snapshot, event) {
    if (event.boundary === "connect" || event.boundary === "disconnect") {
      snapshot.parts.clear();
      snapshot.disconnected = event.boundary === "disconnect";
    }
    // The serial reader can flush a partial line after the port has already closed.
    if (snapshot.disconnected || !event.part) return;
    if (snapshot.parts.has(event.part) || snapshot.parts.size < 128)
      snapshot.parts.set(event.part, event);
  }
  function eventBlock(event, isPart) {
    const line = el("div");
    line.className = "rp-line";
    line.dataset.kind = eventKinds[kindOf(event)].key;
    const meaning = event.issue_level === "ERROR" ? "错误"
      : event.issue_level === "WARN" ? "告警"
      : event.boundary === "connect" ? "已连接" : event.level === "PASS" ? "通过" : "";
    const title = el(
      "strong",
      isPart
        ? event.part_name || event.part
        : [meaning, event.level, event.source].filter(Boolean).join(" · "),
    );
    const detail = el(
      "span",
      isPart
        ? [event.status, event.value]
            .filter((v) => v != null && v !== "")
            .join(" · ")
        : stripAnsi(event.message),
    );
    const time = el("small", "L" + event.id + " · " + stamp(event.at));
    line.append(title, time, detail);
    return line;
  }
  function show(index, time, force = false) {
    if (position !== time || cursor !== index || force) clearIssue();
    position = time;
    node("Seek").value = time - segment.start;
    node("Seek").setAttribute("aria-valuetext", stamp(time));
    node("Time").textContent = stamp(time);
    node("Elapsed").textContent = elapsed(time - origin);
    if (cursor === index && !force) return;
    cursor = index;
    if (!node("Instant").hidden) {
      const onlyStart = node("LogSection").hidden && events[0].source === "会话" &&
        events[0].level === "INFO" && events[0].message.startsWith("开始测试");
      node("InstantHeading").textContent = onlyStart ? "仅记录了会话开始，尚无设备输出"
        : events.length === 1 ? "单条事件"
        : "同一时刻 · 第 " + (index + 1) + " / " + events.length + " 条";
      node("InstantEvent").replaceChildren(index >= 0 ? eventBlock(events[index], false) : el("p", "尚未到本段第一条日志。"));
    }
    const snapshot = atSegmentStart();
    for (let i = 0; i <= index; i++) reduce(snapshot, events[i]);
    const list = [...snapshot.parts.values()].sort((a, b) => b.id - a.id);
    node("PartSection").hidden = node("LogSection").hidden && !list.length;
    node("Parts").replaceChildren(
      ...(list.length
        ? list.map((e) => eventBlock(e, true))
        : [
            el(
              "p",
              snapshot.disconnected
                ? "该时刻连接已断开。"
                : "这时还没有部件报告。",
            ),
          ]),
    );
    showLog();
    node("Segment").textContent =
      "第 " +
      segment.number +
      " 段 · " +
      (index + 1) +
      " / " +
      events.length +
      " 条";
    setControls();
  }
  function showLog() {
    const filter = node("Filter").value;
    const recent = [];
    for (let i = cursor; i >= 0 && recent.length < 20; i--) {
      const event = events[i];
      if (filter === "all" || filter === eventKinds[kindOf(event)].key ||
          (filter === "issues" && event.issue_level)) recent.push(eventBlock(event, false));
    }
    const empty = cursor < 0 ? "尚未到本段第一条日志。" : "截至此刻，本段没有符合筛选的日志。";
    node("Log").replaceChildren(...(recent.length ? recent : [el("p", empty)]));
  }
  function seek(time) {
    let lo = 0,
      hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (points[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    show(lo - 1, time);
  }
  function paint() {
    const canvas = node("Density");
    const width = Math.max(64, Math.floor(canvas.clientWidth || 300));
    const height = canvas.clientHeight || 50,
      scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    const bins = Math.max(10, Math.min(180, Math.floor(width / 5)));
    const counts = new Uint16Array(bins),
      kinds = new Uint8Array(bins);
    const colors = legend.map(item => getComputedStyle(item.querySelector("i")).backgroundColor);
    const grid = getComputedStyle(canvas).getPropertyValue("--frame").trim();
    const span = Math.max(1, points.at(-1) - segment.start);
    points.forEach((t, i) => {
      const bin = Math.min(
        bins - 1,
        Math.floor(((t - segment.start) / span) * bins),
      );
      counts[bin]++;
      kinds[bin] = Math.max(kinds[bin], kindOf(events[i]));
    });
    const max = Math.max(...counts, 1);
    for (let i = 0; i < bins; i++) {
      const h = counts[i]
        ? 5 + (Math.log1p(counts[i]) / Math.log1p(max)) * 32
        : 1;
      ctx.fillStyle = counts[i] ? colors[kinds[i]] : grid;
      ctx.fillRect(
        (i * width) / bins,
        height - h,
        Math.max(1, width / bins - 1.5),
        h,
      );
    }
  }
  async function load(checkpoint, options = {}) {
    clearIssue();
    const request = ++requestNumber,
      run = selected;
    aborter?.abort();
    const controller = (aborter = new AbortController());
    pause();
    busy = true;
    setControls();
    node("Notice").textContent = "正在读取第 " + checkpoint.number + " 段…";
    try {
      const query = new URLSearchParams({
        after: String(checkpoint.after),
        limit: String(PAGE),
      });
      if (upper != null) query.set("upper", upper);
      const data = await get(
        "/api/replay/" + encodeURIComponent(run) + "/events?" + query,
        { signal: controller.signal },
      );
      if (request !== requestNumber || selected !== run) return;
      upper = data.upper;
      events = data.events;
      segment = checkpoint;
      more = data.more;
      if (!events.length) {
        node("Player").hidden = true;
        node("Notice").textContent = "这次记录是空的。";
        return;
      }
      let previous = checkpoint.start ?? Date.parse(events[0].at);
      if (!Number.isFinite(previous)) previous = 0;
      segment.start = previous;
      points = events.map((e) => {
        const t = Date.parse(e.at);
        previous = Math.max(previous, Number.isFinite(t) ? t : previous);
        return previous;
      });
      if (checkpoint.number === 1) origin = segment.start;
      if (options.rewind) checkpoints.pop();
      else if (checkpoints.at(-1) !== checkpoint) {
        checkpoints.push(checkpoint);
        if (checkpoints.length > KEEP_CHECKPOINTS) checkpoints.shift();
      }
      const compact = points[0] === points.at(-1);
      const singleRun = events.length === 1 && !more && checkpoint.number === 1;
      node("Timeline").hidden = compact;
      node("Instant").hidden = !compact;
      node("Paging").hidden = singleRun;
      node("Search").hidden = singleRun && !options.ref;
      node("LogSection").hidden = singleRun;
      // The backend checks complete key levels. When the whole run fits, we can rule out runs with no keys at all.
      node("Vcd").hidden = checkpoint.number === 1 && !more && !events.some(event => event.part === "buttons");
      node("Player").hidden = false;
      node("Notice").textContent = "";
      const totals = eventKinds.map(() => 0);
      events.forEach(event => totals[kindOf(event)]++);
      legend.forEach((item, i) => { item.querySelector("b").textContent = totals[i]; });
      node("Seek").max = points.at(-1) - segment.start;
      node("First").textContent = stamp(segment.start);
      node("Mid").textContent = stamp((segment.start + points.at(-1)) / 2);
      node("Last").textContent = stamp(points.at(-1));
      busy = false;
      repaint();
      const idx = options.atEnd
        ? events.length - 1
        : options.fromPlay && points[0] > segment.start
          ? -1
          : 0;
      show(idx, idx < 0 ? segment.start : points[idx], true);
      if (options.ref && !panel.hidden) {
        node("Query").focus();
        search.locate(options.ref);
      }
      if (
        options.fromPlay &&
        !panel.hidden &&
        (more || idx < events.length - 1)
      )
        play();
    } catch (error) {
      if (request === requestNumber && !controller.signal.aborted)
        node("Notice").textContent = "回放读取失败 · " + error.message;
    } finally {
      if (request === requestNumber) {
        busy = false;
        setControls();
      }
    }
  }
  function next(fromPlay = false) {
    if (!more || busy) return;
    const snapshot = atSegmentStart();
    events.forEach((event) => reduce(snapshot, event));
    return load(
      {
        after: events.at(-1).id,
        start: points.at(-1),
        ...snapshot,
        number: segment.number + 1,
      },
      { fromPlay },
    );
  }
  function tick(now) {
    if (panel.hidden) {
      pause();
      return;
    }
    const time =
      anchorPosition + (now - anchorTime) * Number(node("Rate").value);
    seek(Math.min(time, points.at(-1)));
    if (time >= points.at(-1)) {
      pause();
      if (more) next(true);
    } else frame = requestAnimationFrame(tick);
  }
  function play() {
    if (busy || !events.length) return;
    if (position >= points.at(-1) && cursor === events.length - 1) {
      if (more) return next(true);
      if (segment.number > 1) {
        checkpoints = [];
        return load(firstCheckpoint(), { fromPlay: true });
      }
      show(0, points[0], true);
    }
    anchorTime = performance.now();
    anchorPosition = position;
    node("Play").textContent = "暂停";
    frame = requestAnimationFrame(tick);
  }
  function reset() {
    search.reset();
    pause();
    clearIssue();
    requestNumber++;
    exportToken++;
    aborter?.abort();
    upper = null;
    events = [];
    points = [];
    checkpoints = [];
    segment = null;
    cursor = -1;
    busy = false;
    node("Player").hidden = true;
    node("Vcd").hidden = true;
    setControls();
  }
  function showHistoryPage(start) {
    historyStart = start;
    const page = historyRuns.slice(start, start + HISTORY_PAGE);
    node("HistoryList").replaceChildren(...page.map(run => {
      const row = el("button");
      const profile = el("span", run.profile);
      const date = new Date(run.started);
      const time = el("time", Number.isFinite(date.getTime()) ? historyDate.format(date) : "时间未知");
      time.dateTime = run.started;
      row.type = "button";
      row.dataset.run = run.id;
      if (String(run.id) === selected) row.setAttribute("aria-current", "true");
      row.append(el("strong", "#" + run.id), profile, time);
      return row;
    }));
    node("HistoryCount").textContent = historyRuns.length + " 次";
    const list = node("HistoryList");
    const active = list.querySelector("[aria-current]");
    if (active && list.clientHeight) {
      if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop;
      else if (active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = active.offsetTop + active.offsetHeight - list.clientHeight;
    }
    node("HistoryPages").hidden = historyRuns.length <= HISTORY_PAGE;
    node("Newer").disabled = start === 0;
    node("Older").disabled = start + page.length >= historyRuns.length;
  }
  function markRun(id) {
    node("Run").value = id;
    node("SelectedRun").textContent = "记录 #" + id;
    const index = historyRuns.findIndex(run => String(run.id) === String(id));
    showHistoryPage(Math.max(0, Math.floor(index / HISTORY_PAGE)) * HISTORY_PAGE);
  }
  async function sessions(id = null, ref = null) {
    const seq = ++visits;
    try {
      const runs = await get("/api/history");
      if (seq !== visits || panel.hidden) return;
      historyRuns = runs;
      node("Workspace").classList.toggle("has-history", runs.length > 1);
      const target = String(id ?? selected ?? "");
      const preferred =
        runs.find((r) => String(r.id) === target) ||
        runs.find((r) => r.id !== state?.run) ||
        runs[0];
      node("Run").replaceChildren(
        ...runs.map((r) => {
          const o = el(
            "option",
            "#" +
              r.id +
              " · " +
              r.profile +
              " · " +
              new Date(r.started).toLocaleString(),
          );
          o.value = r.id;
          return o;
        }),
      );
      if (!preferred) {
        reset();
        selected = "";
        node("Notice").textContent = "还没有能回看的记录。";
        return;
      }
      if (selected === String(preferred.id) && events.length && id === null) {
        markRun(preferred.id);
        return;
      }
      selectRun(preferred.id, String(preferred.id) === String(id) ? ref : null);
    } catch (e) {
      if (seq === visits && !panel.hidden)
        node("Notice").textContent = "读不到这次记录 · " + e.message;
    }
  }
  function selectRun(id, ref = null) {
    reset();
    selected = String(id);
    markRun(id);
    return load(firstCheckpoint(), { ref });
  }
  function activation() {
    if (panel.hidden) {
      search.cancel();
      visits++;
      pause();
      clearIssue();
      return;
    }
    const id = requestedRun, ref = requestedRef;
    requestedRun = requestedRef = null;
    sessions(id, ref);
  }
  node("Run").onchange = () => {
    visits++;
    selectRun(node("Run").value);
  };
  node("HistoryList").onclick = event => {
    const row = event.target.closest("button[data-run]");
    if (!row || row.dataset.run === selected) return;
    visits++;
    selectRun(row.dataset.run);
    node("HistoryList").querySelector('[aria-current="true"]').focus({ preventScroll: true });
  };
  node("Newer").onclick = () => showHistoryPage(historyStart - HISTORY_PAGE);
  node("Older").onclick = () => showHistoryPage(historyStart + HISTORY_PAGE);
  node("Reload").onclick = () => sessions(node("Run").value || null);
  node("Filter").onchange = showLog;
  node("Play").onclick = () => (frame ? pause() : play());
  node("Rate").onchange = () => {
    if (frame) {
      anchorTime = performance.now();
      anchorPosition = position;
    }
  };
  node("Seek").oninput = () => {
    pause();
    seek(segment.start + Number(node("Seek").value));
  };
  node("PrevEvent").onclick = () => {
    pause();
    if (cursor > 0) show(cursor - 1, points[cursor - 1]);
    else if (checkpoints.length > 1)
      load(checkpoints.at(-2), { rewind: true, atEnd: true });
  };
  node("NextEvent").onclick = () => {
    pause();
    if (cursor + 1 < events.length) show(cursor + 1, points[cursor + 1]);
    else next();
  };
  node("FirstPage").onclick = () => {
    checkpoints = [];
    load(firstCheckpoint());
  };
  node("PrevPage").onclick = () => load(checkpoints.at(-2), { rewind: true });
  node("NextPage").onclick = () => next();
  node("NextIssue").onclick = nextIssue;
  node("IssueClose").onclick = () => {
    clearIssue();
    node("NextIssue").focus();
  };
  node("Vcd").onclick = async () => {
    const run = selected,
      version = ++exportToken;
    const path =
      "/api/replay/" + encodeURIComponent(run) + "/keys.vcd?upper=" + upper;
    node("Vcd").disabled = true;
    try {
      const response = await fetch(path, { method: "HEAD" });
      if (version !== exportToken || run !== selected) return;
      if (!response.ok)
        throw Error(
          response.status === 422
            ? "本次未记录 K0/K1/K2 的完整电平。"
            : "无法导出按键波形 · " + response.status,
        );
      const link = el("a");
      link.href = path;
      link.download = "boardbench-" + run + "-keys.vcd";
      panel.append(link);
      link.click();
      link.remove();
    } catch (e) {
      if (version === exportToken) node("Notice").textContent = e.message;
    } finally {
      if (version === exportToken) setControls();
    }
  };
  new MutationObserver(activation).observe(panel, {
    attributes: true,
    attributeFilter: ["hidden"],
  });
  function repaint() {
    if (!panel.hidden && events.length && segment && !node("Timeline").hidden) paint();
  }
  new ResizeObserver(repaint).observe(node("Density"));
  new MutationObserver(repaint).observe(document.documentElement, {
    attributes: true, attributeFilter: ["data-theme"],
  });
  setControls();
  if (!panel.hidden) activation();
  return {
    open(id, ref) {
      if (!panel.hidden) return sessions(id, ref);
      requestedRef = ref;
      requestedRun = id;
      document.querySelector('#tabs [data-tab="replay"]').click();
    },
  };
})();
function openReplay(runId, ref = null) {
  return replayPanel.open(runId, ref);
}
