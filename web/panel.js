"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
};
let token,
  state,
  frozenLogs = null,
  connectionPending = "",
  refreshSequence = 0,
  appliedSequence = 0,
  timer,
  testKey = "",
  logKey = "",
  logLast = 0,
  logRun = null,
  logBuffer = [],
  plotKey = "",
  appVersion = "",
  busy = false;
// Lines kept on the page. The whole run stays in the database for replay and export.
const LOG_KEEP = 3000;
function notice(message) {
  if ($("dialog").open) {
    $("dialogFeedback").textContent = message;
    $("dialogFeedback").hidden = false;
    return;
  }
  $("feedback").textContent = message;
  $("feedback").className = "show";
  clearTimeout(timer);
  timer = setTimeout(() => ($("feedback").className = ""), 5000);
}
async function get(path, init) {
  const r = await fetch(path, init);
  if (!r.ok) {
    const text = await r.text();
    let message = text;
    try {
      message = JSON.parse(text).error || text;
    } catch {}
    throw Error(message);
  }
  return r.json();
}
async function act(op, data = {}) {
  await get("/api/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-BoardBench": token },
    body: JSON.stringify({ ...data, run: state.run }),
  });
  await refresh();
}
function handle(fn) {
  return async () => {
    try {
      await fn();
    } catch (e) {
      notice(e.message);
    }
  };
}
function bind(id, fn) {
  $(id).onclick = handle(fn);
}
function button(title, fn) {
  const b = el("button", title);
  b.onclick = handle(fn);
  return b;
}
const fmtTime = (ts) =>
  new Date(ts).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
function modal(title) {
  const body = el("div");
  body.id = "dialogBody";
  $("dialogBody").replaceWith(body);
  $("dialogTitle").textContent = title;
  $("dialogFeedback").hidden = true;
  $("dialogFeedback").textContent = "";
  if (!$("dialog").open) $("dialog").showModal();
  $("dialog").scrollTop = 0;
  return body;
}
async function setup() {
  const d = await get("/api/setup");
  token = d.token;
  appVersion = d.version || "";
  window.showDesktopUpdate?.(d.desktop_update);
  suitePlans = d.plans;
  const selected = $("profile").value;
  $("profile").replaceChildren(...d.profiles.map((x) => new Option(x, x)));
  if (selected) $("profile").value = selected;
  if (!$("ip").value) $("ip").value = d.ip;
}
async function ports() {
  const rows = await get("/api/ports");
  const old = $("port").value;
  $("port").replaceChildren(
    ...rows.map((x) => new Option(x.path + " · " + (x.saved?.name || x.label), x.path)),
  );
  if (!rows.length) $("port").add(new Option("没找到 USB 端口", ""));
  if (rows.some((x) => x.path === old)) $("port").value = old;
  portSettings(rows);
  $("portNote").dataset.usb = rows.length
    ? "找到 " + rows.length + " 个 USB 端口，选你的板子后点“连接”。"
    : "没找到 USB 端口。插上数据线后点“重新找端口”。";
  if (state) buttons();
}
function buttons() {
  const connected = state.connected,
    job = Boolean(state.job),
    port = Boolean($("port").value);
  const mode = $("transport").value;
  const net = mode !== "串口";
  $("transport").closest(".controls").dataset.mode = net ? "network" : "serial";
  const input = net ? $("netPort") : $("baud");
  const validNumber = input.value !== "" && input.validity.valid &&
    Number.isInteger(input.valueAsNumber);
  const ready = validNumber && (net ? Boolean($("host").value.trim()) : port);
  const waiting = connected && mode === "UDP" && !state.connection_rx;
  const status = !connected ? "未连接设备" : waiting ? "UDP 等待首包"
    : mode === "UDP" ? "已收到 UDP 数据" : mode === "串口" ? "串口已连接" : "TCP 已连接";
  if ($("linkState").textContent !== status) $("linkState").textContent = status;
  const indicator = $("linkState").parentElement;
  indicator.classList.toggle("connected", connected && !waiting);
  indicator.classList.toggle("waiting", waiting);
  $("connectionControls").dataset.connected = String(connected);
  const autoMessage = !net && state.auto_usb ? state.usb_message : "";
  const hint = net
    ? !$("host").value.trim() ? "请填写设备 IP 或主机名。" : !validNumber ? "请输入 1–65535 之间的端口号。" : "地址已填好，可以连接。"
    : port && !validNumber ? "波特率需为 300–4000000 之间的整数，常用 115200。"
    : autoMessage || $("portNote").dataset.usb || "正在查找 USB 端口…";
  const note = $("portNote");
  note.hidden = connected;
  if (!connected && note.textContent !== hint) note.textContent = hint;
  note.classList.toggle("warn", /重启|断开|失败|停止|出错/.test(autoMessage));
  document.querySelectorAll(".usb").forEach((e) => (e.hidden = net));
  document.querySelectorAll(".net").forEach((e) => (e.hidden = !net));
  $("host").disabled =
    $("netPort").disabled =
    $("transport").disabled =
      connected || job || Boolean(connectionPending);
  $("connect").textContent = connectionPending || (connected ? "断开" : "连接");
  $("connect").disabled = Boolean(connectionPending) || (!connected && (!ready || job));
  $("port").disabled =
    $("baud").disabled =
    $("framing").disabled =
      connected || job || Boolean(connectionPending);
  $("identifyMcu").disabled = !connected || net || job || Boolean(connectionPending) ||
    Boolean(state.endurance || state.echo || state.suite?.status === "运行中");
  $("probe").disabled = $("backup").disabled = net || !port || job || Boolean(connectionPending);
  $("stop").disabled = !job;
  $("all").disabled =
    !connected || job || !state.tests.some((t) => t.kind === "serial");
  $("send").disabled = !connected || job;
  $("new").disabled = job || Boolean(state.echo);
  $("ending").disabled = $("encoding").value === "HEX";
}
function mark(t) {
  const body = modal(t.name);
  body.append(el("p", t.step));
  const label = el("label", "实测现象或跳过原因");
  const input = el("textarea");
  input.rows = 3;
  label.append(input);
  const actions = el("div");
  actions.className = "row";
  for (const status of ["通过", "失败", "跳过"])
    actions.append(
      button(status, async () => {
        if (!input.value.trim()) {
          input.focus();
          throw Error("请先填写观察结果。");
        }
        await act("mark", { name: t.name, state: status, detail: input.value });
        $("dialog").close();
      }),
    );
  body.append(label, actions);
}
function tests() {
  const key = JSON.stringify([
    state.run,
    state.results,
    state.connected,
    state.job,
  ]);
  if (key === testKey) return;
  testKey = key;
  const open = new Set(
    [...$("tests").querySelectorAll("details[open]")].map(
      (d) => d.dataset.name,
    ),
  );
  const results = new Map(state.results.map((r) => [r.name, r]));
  const nodes = state.tests.map((t) => {
    const row = el("details");
    row.className = "test";
    row.dataset.name = t.name;
    row.dataset.result = results.get(t.name)?.state || "未测";
    row.open = open.has(t.name);
    const summary = el("summary");
    summary.append(
      el("span", t.name),
      el(
        "small",
        (t.kind === "serial" ? "自动" : "人工") +
          " · " +
          (results.get(t.name)?.state || "还没测"),
      ),
    );
    row.append(summary, el("p", t.step));
    if (t.kind === "serial")
      row.append(el("p", "发送 " + t.tx + "  →  等板子回答里出现 " + t.expect));
    if (results.has(t.name)) row.append(el("p", results.get(t.name).detail));
    const b = button(t.kind === "serial" ? "发命令检查" : "记下看到的情况", () =>
      t.kind === "serial" ? act("cases", { name: t.name }) : mark(t),
    );
    b.disabled = t.kind === "serial" && (!state.connected || !!state.job);
    row.append(b);
    return row;
  });
  for (const r of state.results.filter(
    (r) => !state.tests.some((t) => t.name === r.name),
  )) {
    const p = el("p", r.name + " · " + r.state + " · " + r.detail);
    nodes.unshift(p);
  }
  $("tests").replaceChildren(...nodes);
  $("suite").textContent = state.profile + " · " + state.tests.length + " 项";
}
function currentLogs() {
  return selectedPart ? partLogs : logBuffer;
}
function setLogFollow(follow) {
  frozenLogs = follow ? null : currentLogs().slice();
  $("pause").setAttribute("aria-pressed", String(!follow));
  updateLogCount();
}
function updateLogCount() {
  const stream = $("stream");
  const count = stream.firstElementChild?.matches(".line") ? stream.childElementCount : 0;
  const held = frozenLogs?.at(-1)?.id || 0;
  const missed = frozenLogs ? currentLogs().filter((r) => r.id > held).length : 0;
  $("logCount").textContent = count + " 条" + (frozenLogs ? " · 已停住" : "");
  $("pause").textContent = !frozenLogs ? "停在这里" : missed ? "回到最新 · +" + missed : "回到最新";
}
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
function deviceLevel(r) {
  if (r.level !== "RX") return "";
  const text = stripAnsi(r.message).trimStart();
  // Same two patterns as boardbench/reports/replay.py.
  if (/^(?:E\s*\(\d+\)|(?:\[\s*\d+\])?\[E\]|(?:\[[\d:.,]+\]\s*)?<err>|ERR(?:OR)?\b|panic\b|Guru Meditation|abort\(\) was called|assert(?:ion)? failed|Backtrace:|Traceback \(most recent call last\)|Brownout detector)/i.test(text))
    return "ERROR";
  if (/^(?:W\s*\(\d+\)|(?:\[\s*\d+\])?\[W\]|(?:\[[\d:.,]+\]\s*)?<wrn>|WARN(?:ING)?\b)/i.test(text)) return "WARN";
  return "";
}
function logLine(r, hex) {
  const line = el("div");
  line.className = "line";
  const shown = deviceLevel(r) || r.level;
  line.dataset.level = shown;
  const time = el("time", fmtTime(r.at));
  time.title = r.at;
  const tag = el("span", shown === r.level ? r.level : shown === "ERROR" ? "RX 错误" : "RX 告警");
  tag.className = "tag " + shown;
  const msg = el("span");
  msg.className = "msg";
  // Every RX/TX line comes from the same port; only software lines say where they are from.
  if (r.level !== "RX" && r.level !== "TX") {
    const source = el("span", r.source + " │ ");
    source.className = "src";
    msg.append(source);
  }
  const ref = r.source === "设备识别" && r.message.match(/ · 原文 (L[0-9]+)$/);
  if (ref) {
    const run = state.run;
    const link = button("原文 " + ref[1], () => showEvidence({ run }, ref[1]));
    link.className = "text-link";
    msg.append(r.message.slice(0, ref.index) + " · ", link);
  } else msg.append(hex && r.raw ? r.raw : stripAnsi(r.message));
  line.append(time, tag, msg);
  return line;
}
function logs(force = false) {
  if (!state) return;
  if (frozenLogs && !force) return updateLogCount();
  const query = $("search").value.toLowerCase(),
    level = $("level").value,
    hex = $("hex").checked;
  const records = frozenLogs || currentLogs();
  const last = records.at(-1)?.id || 0;
  const key = [state.run, selectedPart, query, level, hex].join("/");
  if (key === logKey && last === logLast && !force) return;
  const stream = $("stream");
  const matches = (r) =>
    (!level || r.level === level || deviceLevel(r) === level) &&
    (!query ||
      [r.message, r.source, r.at, fmtTime(r.at), r.raw].some((t) => t.toLowerCase().includes(query)));
  // Same view, newer lines: append them, so a text selection and the scroll position survive.
  const append = !force && key === logKey && !selectedPart && last > logLast &&
    stream.firstElementChild?.matches(".line");
  const previousTop = stream.scrollTop;
  if (append) {
    stream.append(...records.filter((r) => r.id > logLast && matches(r)).map((r) => logLine(r, hex)));
    while (stream.childElementCount > LOG_KEEP) stream.firstElementChild.remove();
  } else {
    const lines = records.filter(matches);
    stream.replaceChildren(...lines.map((r) => logLine(r, hex)));
    if (!lines.length) {
      const message = query || level ? "没有符合条件的记录。"
        : selectedPart ? "这个部件还没有报告过。" : "还没有记录。连上板子后，板子输出的内容会出现在这里。";
      stream.append(el("p", message));
    }
  }
  logKey = key;
  logLast = last;
  $("clearLogFilters").hidden = !query && !level;
  stream.scrollTop = frozenLogs ? previousTop : stream.scrollHeight;
  updateLogCount();
}
function numeric(line) {
  try {
    const v = JSON.parse(line);
    if (v?.bb === 1 && typeof v.part === "string")
      return v.part === "imu" && v.status === "sample" ? motionChannels(v.value) : [];
    if (v && typeof v === "object")
      return Object.entries(v).filter(([, x]) => Number.isFinite(x));
  } catch {}
  const m = [
    ...line.matchAll(
      /([\w.\-]+)\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/gi,
    ),
  ];
  if (m.length)
    return m
      .map((x) => [x[1], Number(x[2])])
      .filter(([, x]) => Number.isFinite(x));
  const cells = line.trim().split(",");
  if (
    cells.length &&
    cells.every((v) => v.trim() !== "" && Number.isFinite(Number(v)))
  )
    return cells.map((x, i) => ["CH" + (i + 1), Number(x)]);
  return [];
}
function plots() {
  if ($("signal").hidden) return;
  const look = document.documentElement.dataset;
  const key = [state.run, logBuffer.at(-1)?.id, look.theme].join("/");
  if (key === plotKey) return;
  plotKey = key;
  const seen = new Map();
  for (const r of logBuffer)
    if (r.level === "RX")
      for (const [k, v] of numeric(stripAnsi(r.message))) {
        if (!seen.has(k) && seen.size < 64) seen.set(k, []);
        seen.get(k)?.push(v);
      }
  // Boot logs are full of one-off "key = 3"; keep what repeats, busiest first.
  const channels = [...seen].filter(([, vs]) => vs.length > 1)
    .sort((a, b) => b[1].length - a[1].length).slice(0, 16);
  $("charts").replaceChildren();
  if (!channels.length)
    $("charts").append(el("p", '还没有能画的数字。板子连续输出像 {"x":1.2,"y":3.4} 这样的行，就会出现曲线。'));
  const palette = ["--tool-teal", "--tool-amber", "--tool-green", "--tool-rose"];
  const colors = getComputedStyle($("charts"));
  for (const [k, vs] of channels) {
    const box = el("div");
    box.className = "plot";
    const low = Math.min(...vs),
      high = Math.max(...vs);
    const colorKey = [...k].reduce((n, ch) => (n * 31 + ch.codePointAt(0)) >>> 0, 0);
    const colour = colors.getPropertyValue(palette[colorKey % palette.length]);
    box.style.setProperty("--series", colour);
    const head = el("div");
    head.className = "plot-head";
    head.append(el("strong", k), el("b", String(vs.at(-1))));
    box.append(head, el("small", "最低 " + low + "　最高 " + high + "　·　" + vs.length + " 个采样"));
    const c = el("canvas");
    c.width = 700;
    c.height = 100;
    c.setAttribute("aria-label", k + " 趋势");
    box.append(c);
    $("charts").append(box);
    const ctx = c.getContext("2d");
    ctx.strokeStyle = ctx.fillStyle = colour;
    ctx.lineWidth = 2;
    ctx.beginPath();
    vs.forEach((v, i) => {
      const x = 4 + (i * 690) / Math.max(1, vs.length - 1),
        y = high === low ? 50 : 95 - ((v - low) * 90) / (high - low);
      if (i) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        ctx.fillRect(x, y, 2, 2);
      }
    });
    ctx.stroke();
  }
}
async function refresh() {
  const sequence = ++refreshSequence;
  const next = await get("/api/state?after=" + (logBuffer.at(-1)?.id || 0));
  if (sequence < appliedSequence) return;
  appliedSequence = sequence;
  const changed = state?.run !== next.run;
  if (next.run !== logRun) {
    logRun = next.run;
    logBuffer = [];
  }
  const newest = logBuffer.at(-1)?.id || 0;
  for (const row of next.logs) if (row.id > newest) logBuffer.push(row);
  if (logBuffer.length > LOG_KEEP) logBuffer.splice(0, logBuffer.length - LOG_KEEP);
  next.logs = logBuffer;
  state = next;
  document.dispatchEvent(new CustomEvent("boardbench:usb-screen", {detail:state}));
  if (changed) {
    $("profile").value = state.profile;
    setLogFollow(true);
  }
  $("badge").textContent = "BoardBench " + appVersion;
  $("badge").classList.remove("down");
  $("run").textContent = "#" + state.run;
  renderCounts();
  $("bytes").textContent =
    state.rx.toLocaleString() + " / " + state.tx.toLocaleString();
  $("job").textContent = state.job || "没有任务";
  $("echo").textContent = state.echo ? "结束回声测试" : "开始回声测试";
  $("ota").value = state.echo;
  $("echoInfo").textContent = state.echo
    ? "正在等板子连过来 · 已收到 " + state.frames + " 段声音"
    : "回声测试没开";
  const checkin = state.echo_checkin;
  const checkinLink = $("echoCheckin");
  checkinLink.hidden = !checkin;
  if (checkin) {
    const summary = Object.entries(checkin.fields).map(([k, v]) => k + " " + v).join(" · ");
    checkinLink.textContent = "板子最近一次连过来 · " + (summary || "没说型号") + " · L" + checkin.log_id;
    checkinLink.onclick = handle(() => showEvidence({run: checkin.run}, "L" + checkin.log_id));
  }
  $("logCSV").href = "/api/report/" + state.run + "/csv";
  $("template").href =
    "/api/template?name=" + encodeURIComponent($("profile").value);
  if (
    state.usb_ports &&
    $("port").dataset.paths !==
      JSON.stringify(state.usb_ports)
  ) {
    const chosen = $("port").value;
    const rows = state.usb_ports;
    $("port").dataset.paths = JSON.stringify(rows);
    $("port").replaceChildren(
      ...rows.map((x) => new Option(x.path + " · " + (x.saved?.name || x.label), x.path)),
    );
    if (!rows.length) $("port").add(new Option("没找到 USB 端口", ""));
    if (rows.some((x) => x.path === chosen)) $("port").value = chosen;
    portSettings(rows);
    $("portNote").dataset.usb = rows.length
      ? "找到 " + rows.length + " 个 USB 端口，选你的板子后点“连接”。"
      : "请用 USB 数据线把板子接到电脑上。";
  }
  if (state.connected) {
    $("transport").value = state.transport;
    if (state.transport === "串口") {
      $("port").value = state.port;
      $("baud").value = state.baud;
      $("framing").value = state.framing;
    } else {
      $("host").value = state.network_host;
      $("netPort").value = state.network_port;
    }
  }
  buttons();
  tests();
  renderSuite();
  $("endurance").textContent = state.endurance ? "稳定性测试中 · " + state.endurance.variant : "长时间稳定性测试";
  renderComponents();
  renderFlash();
  renderOverview(state);
  renderMotion(state);
  updateSmart();
  logs();
  plots();
}
bind("scan", ports);
bind("connect", async () => {
  if ($("connect").disabled || connectionPending) return;
  connectionPending = state.connected ? "正在断开…" : "正在连接…";
  buttons();
  try {
    if (state.connected) await act("disconnect");
    else if ($("transport").value === "串口") {
      await act("connect", {
        port: $("port").value, baud: $("baud").value, framing: $("framing").value,
      });
    } else {
      await act("network", {
        transport: $("transport").value, host: $("host").value.trim(), port: $("netPort").value,
      });
    }
  } finally {
    connectionPending = "";
    buttons();
  }
});
bind("new", () => act("new", { profile: $("profile").value }));
bind("identifyMcu", async () => {
  if ($("identifyMcu").disabled) return;
  $("identifyMcu").disabled = true;
  await act("identify-mcu", {port: state.port, connection_id: state.connection_id});
});
bind("probe", () => {
  const body = modal("读芯片型号和闪存");
  body.append(
    el(
      "p",
      "会先停止接收 " +
        $("port").value +
        "，让板子重启进“下载模式”，读出芯片型号、闪存大小等信息，读完板子会再重启一次。不会改动板子里的内容。",
    ),
    button("重启并读取", async () => {
      await act("probe", { port: $("port").value });
      $("dialog").close();
    }),
  );
});
bind("backup", () => {
  const body = modal("备份整块闪存");
  body.append(
    el(
      "p",
      "板子会重启进“下载模式”，把里面的全部内容读出来存到电脑上（16 MB 大约要几分钟），不会改动板子。读完后在“导出报告”里能下载这个备份文件。文件里可能有 Wi-Fi 密码等信息，请别随便发给别人。",
    ),
    button("重启并开始备份", async () => {
      await act("backup", { port: $("port").value });
      $("dialog").close();
    }),
  );
});
bind("all", () => act("cases", { all: true }));
bind("stop", () => act("stop"));
const sent = [];
let sentAt = 0;
bind("send", async () => {
  const text = $("sendText").value;
  await act("send", {
    text,
    hex: $("encoding").value === "HEX",
    ending: $("ending").value,
  });
  if (sent.at(-1) !== text) sent.push(text);
  sentAt = sent.length;
  $("sendText").select();
});
$("sendText").addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const box = e.target;
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    if (!$("send").disabled) $("send").click();
  } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && sent.length && !box.value.includes("\n")) {
    e.preventDefault();
    sentAt = Math.max(0, Math.min(sent.length, sentAt + (e.key === "ArrowUp" ? -1 : 1)));
    box.value = sent[sentAt] ?? "";
  }
});
bind("note", async () => {
  await act("note", { text: $("noteText").value });
  $("noteText").value = "";
});
bind("echo", () =>
  act("echo", {
    enable: !state.echo,
    host: $("ip").value,
    port: $("lanPort").value,
  }),
);
bind("import", () => $("file").click());
$("file").onchange = handle(async () => {
  const f = $("file").files[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    previewProfile(data);
  } finally {
    $("file").value = "";
  }
});
$("profile").onchange = () => {
  $("template").href =
    "/api/template?name=" + encodeURIComponent($("profile").value);
  if (state) renderSuite();
};
$("transport").onchange =
  $("encoding").onchange =
    () => buttons();
for (const id of ["host", "netPort", "baud"]) $(id).oninput = () => state && buttons();
bind("pause", () => {
  setLogFollow(Boolean(frozenLogs));
  if (!frozenLogs) logs(true);
});
// Follow mode stops only when the user scrolls up or selects text. Layout changes (a tab
// coming back, the window resizing, new lines landing) also fire scroll events and must not.
(() => {
  const stream = $("stream");
  let touched = 0;
  const touch = (e) => {
    if (e.type !== "pointermove" || e.buttons) touched = performance.now();
  };
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown", "pointermove"])
    stream.addEventListener(type, touch, { passive: true });
  stream.addEventListener("scroll", () => {
    if (frozenLogs || performance.now() - touched > 1000) return;
    if (stream.scrollHeight - stream.clientHeight - stream.scrollTop > 12) setLogFollow(false);
  });
  document.addEventListener("selectionchange", () => {
    const picked = getSelection();
    if (!frozenLogs && !picked.isCollapsed && stream.contains(picked.anchorNode)) setLogFollow(false);
  });
  document.addEventListener("boardbench:tab", () =>
    requestAnimationFrame(() => {
      if (!frozenLogs) stream.scrollTop = stream.scrollHeight;
    }),
  );
})();
bind("clearLogFilters", () => {
  $("search").value = $("level").value = "";
  logs(true);
  $("search").focus();
});
for (const id of ["search", "level", "hex"]) $(id).oninput = () => logs(true);
bind("history", async () => {
  const rows = await get("/api/history");
  const body = modal("导出报告和以前的记录");
  body.append(el("p", "每次连接或换板子型号都会新开一条记录。选一条下载：TXT 给人看，JSON 是完整数据（给工具用），表格（CSV）能用 Excel 打开。"));
  archiveTools(body);
  for (const r of rows) {
    const box = el("div");
    box.className = "hist";
    box.append(
      el("strong", "#" + r.id + " · " + r.profile),
      el(
        "p",
        new Date(r.started).toLocaleString() + " · " + (r.port || "没连板子"),
      ),
    );
    const downloads = el("div");
    downloads.className = "report-downloads";
    for (const f of ["txt", "json", "csv"]) {
      const a = el("a", { txt: "TXT 报告", json: "JSON 完整数据", csv: "表格 CSV" }[f] + " ↓");
      a.href = "/api/report/" + r.id + "/" + f;
      downloads.append(a);
    }
    box.append(downloads);
    for (const f of r.backups || []) {
      const a = el("a", "闪存备份文件 ↓");
      a.href = "/api/backup/" + f.id;
      box.append(a, el("p", "SHA-256 " + f.sha256));
    }
    const actions = el("div");
    actions.className = "row";
    actions.append(
      button("分享故障记录", () => previewPack(r.id)),
      button("回看", () => {
        $("dialog").close();
        openReplay(r.id);
      }),
      button("AI 帮我看", () => {
        $("dialog").close();
        openAnalysis(r.id);
      }),
    );
    box.append(actions);
    body.append(box);
  }
});
// Reviewing a saved run works offline. Reveal the live connection controls on demand.
function connectionToolbar(compact, expanded = false) {
  const button = $("connectionSettings");
  button.hidden = !compact;
  button.setAttribute("aria-expanded", String(expanded));
  button.textContent = expanded ? "收起连接设置" : "连接设置";
  $("connectionControls").hidden = compact && !expanded;
  button.closest(".bar").classList.toggle("compact", compact && !expanded);
  document.body.classList.toggle("offline-tools", compact && !expanded);
}
$("connectionSettings").onclick = () =>
  connectionToolbar(true, $("connectionSettings").getAttribute("aria-expanded") !== "true");
const tabButtons = [...document.querySelectorAll(".rail [data-tab]")];
for (const b of tabButtons)
  b.onclick = () => {
    connectionToolbar(["analysis", "replay"].includes(b.dataset.tab));
    document.body.classList.toggle("ai-view", ["analysis", "replay", "overview", "screen"].includes(b.dataset.tab));
    if (b.dataset.tab !== "monitor" && selectedPart) {
      clearPart();
      logs(true);
    }
    for (const n of tabButtons) {
      if (n === b) n.setAttribute("aria-current", "page");
      else n.removeAttribute("aria-current");
      n.classList.toggle("active", n === b);
    }
    document
      .querySelectorAll(".tab")
      .forEach((n) => (n.hidden = n.id !== b.dataset.tab));
    document.dispatchEvent(new CustomEvent("boardbench:tab", {detail:b.dataset.tab}));
    if (state) {
      renderCounts();
      plots();
      if (b.dataset.tab === "hardware") updateSmart();
      if (b.dataset.tab === "overview") renderOverview(state);
      if (b.dataset.tab === "signal") renderMotion(state);
      if (b.dataset.tab === "flash") renderFlash(true);
    }
  };
for (const b of document.querySelectorAll("[data-go]"))
  b.onclick = () => {
    if (b.dataset.go === "report") return $("history").click();
    document.querySelector('.rail [data-tab="' + b.dataset.go + '"]').click();
    if (b.dataset.errors) {
      $("level").value = "ERROR";
      logs(true);
    }
    if (b.dataset.focus) $(b.dataset.focus).focus();
  };
// Drag the divider to trade checklist width for log width; double-click restores the default.
(() => {
  const grid = $("workGrid"), bar = $("splitter");
  const apply = (px) => {
    const width = Math.round(Math.max(320, px));
    grid.style.setProperty("--split", width + "px");
    localStorage.setItem("boardbench.split", width);
  };
  const saved = Number(localStorage.getItem("boardbench.split"));
  if (saved) grid.style.setProperty("--split", saved + "px");
  bar.onpointerdown = (e) => {
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("dragging");
    const left = $("testMainPanel").getBoundingClientRect().left;
    bar.onpointermove = (move) => apply(move.clientX - left);
  };
  bar.onpointerup = bar.onpointercancel = () => {
    bar.onpointermove = null;
    bar.classList.remove("dragging");
  };
  bar.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    apply($("testMainPanel").getBoundingClientRect().width + (e.key === "ArrowLeft" ? -24 : 24));
  };
  bar.ondblclick = () => {
    grid.style.removeProperty("--split");
    localStorage.removeItem("boardbench.split");
  };
})();
// The "how to read this page" notes open and close together, and stay the way you left them.
function showHints(open) {
  for (const hint of document.querySelectorAll(".explain")) hint.open = open;
}
document.addEventListener("toggle", (e) => {
  if (!e.target.matches?.(".explain")) return;
  localStorage.setItem("boardbench.hints", e.target.open ? "on" : "off");
  showHints(e.target.open);
}, true);
document.documentElement.dataset.theme = localStorage.getItem("boardbench.mode") || "light";

bind("theme", () => {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("boardbench.mode", theme);
  if (state) plots();
});
document.addEventListener("DOMContentLoaded", async () => {
  showHints(localStorage.getItem("boardbench.hints") === "on");
  try {
    await setup();
    await ports();
    await refresh();
  } catch (e) {
    notice(e.message);
  }
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!token) await setup();
      await refresh();
    } catch {
      $("badge").textContent = "软件后台没响应";
      $("badge").classList.add("down");
      renderMotion(null);
      renderOverview(null);
      if (!$("hardware").hidden) smartUnavailable("软件后台没响应，恢复后会接着检查。");
    } finally {
      busy = false;
    }
  }, 500);
});
