// BOSS直聘自动投递助手 v6.2.0
// Edge 扩展版本 - 支持完整配置

(function () {
    'use strict';

    // ===================== 默认配置 =====================
    const DEFAULT_CONFIG = {
        maxJobs: 30,
        minDelay: 4000,
        maxDelay: 7000,
        // 关键词过滤：职位名/公司名 包含以下任一词才投递（留空=不限制）
        includeKeywords: [],
        // 关键词剔除：职位名/公司名 包含以下任一词则跳过
        excludeKeywords: [],
        // 薪资过滤（留空=不限制），如 "10K" "15K-25K"
        minSalaryK: 0,
        // 自定义打招呼语（多条则随机选一条）
        greetings: ['您好，我对这个岗位很感兴趣，希望能进一步沟通。'],
        // 调试面板是否显示
        showDebug: true,
    };

    let CONFIG = { ...DEFAULT_CONFIG };

    // 从 localStorage 读取保存的配置
    function loadConfig() {
        try {
            const saved = localStorage.getItem('boss_auto_apply_config');
            if (saved) {
                const parsed = JSON.parse(saved);
                CONFIG = Object.assign({}, DEFAULT_CONFIG, parsed);
            }
        } catch (e) { /* 读取失败则用默认值 */ }
    }

    function saveConfig() {
        try {
            localStorage.setItem('boss_auto_apply_config', JSON.stringify(CONFIG));
        } catch (e) { /* 忽略 */ }
    }

    loadConfig();

    // ===================== 状态变量 =====================
    let running = false;
    let appliedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let appliedJobs = new Set();
    let stopRequested = false;
    let logLines = [];
    let debugLines = [];
    let stuckAttempts = 0;   // 记录连续卡死的次数，用于触发刷新/重新搜索
    const MAX_STUCK_ATTEMPTS = 3; // 最多重试3次（第1次刷新当前页，第2次重搜，第3次放弃）

    // ===================== 工具函数 =====================
    function delay(min, max) {
        return new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
    }

    function getRandomGreeting() {
        const list = CONFIG.greetings.filter(g => g.trim());
        if (list.length === 0) return '您好，我对这个岗位很感兴趣，希望能进一步沟通。';
        return list[Math.floor(Math.random() * list.length)];
    }

    function parseSalaryK(salaryText) {
        if (!salaryText) return 0;
        // 匹配如 "10K-20K" "8K" "15K·13薪" "面议"
        const match = salaryText.match(/(\d+(\.\d+)?)[Kk]/);
        return match ? parseFloat(match[1]) : 0;
    }

    // 检查是否应该投递该职位
    function shouldApply(jobTitle, company, salary) {
        const text = (jobTitle + ' ' + company).toLowerCase();

        // 包含关键词过滤（白名单）
        if (CONFIG.includeKeywords.length > 0) {
            const hasInclude = CONFIG.includeKeywords.some(kw => kw && text.includes(kw.toLowerCase()));
            if (!hasInclude) {
                debugLog('⏭️ 不在白名单: "' + jobTitle + '"');
                return { pass: false, reason: '不在目标方向: ' + jobTitle };
            }
        }

        // 剔除关键词（黑名单）
        if (CONFIG.excludeKeywords.length > 0) {
            const hitExclude = CONFIG.excludeKeywords.find(kw => kw && text.includes(kw.toLowerCase()));
            if (hitExclude) {
                debugLog('⏭️ 命中黑名单 "' + hitExclude + '": "' + jobTitle + '"');
                return { pass: false, reason: '已剔除 [' + hitExclude + ']: ' + jobTitle };
            }
        }

        // 薪资过滤
        if (CONFIG.minSalaryK > 0) {
            const salaryK = parseSalaryK(salary);
            if (salaryK > 0 && salaryK < CONFIG.minSalaryK) {
                debugLog('⏭️ 薪资不达标 ' + salaryK + 'K < ' + CONFIG.minSalaryK + 'K');
                return { pass: false, reason: '薪资 ' + salary + ' < ' + CONFIG.minSalaryK + 'K' };
            }
        }

        return { pass: true };
    }

    // ===================== 像素风 UI 资源（纯样式层，不改动投递逻辑） =====================
    const PX_STYLE_ID = 'boss-pixel-ui-style';
    const PX_CSS = `
    [data-px="boss"] {
      --px-accent: #0E9E90;
      --px-accent-btn: #0C8C80;
      --px-accent-dark: #086E65;
      --px-accent-soft: #D6F3ED;
      --px-accent-line: #74D5CA;
      --px-paper: #FFF8E7;
      --px-paper-deep: #F5E6C4;
      --px-paper-light: #FFFDF6;
      --px-ink: #3E2E1F;
      --px-ink-soft: #7B6349;
      --px-ink-faint: #A99378;
      --px-line: #DEC9A2;
      --px-line-dark: #C3A97C;
      --px-shadow: rgba(62, 46, 31, .26);
      --px-green: #43A85B;
      --px-green-dark: #2C7A41;
      --px-green-soft: #E6F6E2;
      --px-red: #E05A4E;
      --px-red-dark: #A8352C;
      --px-red-soft: #FDE8E4;
      --px-gold: #DDA01A;
      --px-gold-dark: #96670A;
      --px-gold-soft: #FFF3CC;
      --px-font: "Zpix", "Fusion Pixel 12px Proportional SC", "Press Start 2P", "Silkscreen", "Courier New", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", monospace;
    }
    [data-px="boss"], [data-px="boss"] * { box-sizing: border-box; }

    /* 像素方块滚动条 */
    [data-px="boss"] ::-webkit-scrollbar { width: 10px; height: 10px; }
    [data-px="boss"] ::-webkit-scrollbar-track { background: var(--px-paper-deep); border: 2px solid var(--px-line); }
    [data-px="boss"] ::-webkit-scrollbar-thumb { background: var(--px-accent); border: 2px solid var(--px-ink); }
    [data-px="boss"] ::-webkit-scrollbar-thumb:hover { background: var(--px-accent-btn); }
    [data-px="boss"] ::-webkit-scrollbar-corner { background: var(--px-paper-deep); }

    /* ===== 游戏对话框主窗口 ===== */
    [data-px="boss"] .px-window {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 99999;
      width: 404px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 48px);
      overflow-y: auto;
      overflow-x: hidden;
      margin: 0;
      padding: 0;
      background: var(--px-paper);
      border: 3px solid var(--px-ink);
      border-radius: 0;
      outline: 2px solid var(--px-accent);
      outline-offset: 3px;
      box-shadow: 7px 7px 0 var(--px-shadow);
      font-family: var(--px-font);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.45;
      color: var(--px-ink);
      text-align: left;
      user-select: none;
      -webkit-font-smoothing: antialiased;
    }

    /* ===== 标题栏 ===== */
    [data-px="boss"] .px-titlebar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 0;
      padding: 9px 11px;
      background-color: var(--px-accent);
      background-image:
        linear-gradient(45deg, rgba(255, 255, 255, .10) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, .10) 75%),
        linear-gradient(45deg, rgba(255, 255, 255, .10) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, .10) 75%);
      background-size: 8px 8px;
      background-position: 0 0, 4px 4px;
      border-bottom: 3px solid var(--px-ink);
      color: #fff;
    }
    [data-px="boss"] .px-brand { display: flex; align-items: center; gap: 7px; min-width: 0; }
    [data-px="boss"] .px-emblem {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      flex: none;
      background: var(--px-paper-light);
      border: 2px solid var(--px-ink);
      box-shadow: 2px 2px 0 rgba(62, 46, 31, .35);
    }
    [data-px="boss"] .px-title {
      font-size: 15px;
      font-weight: 800;
      letter-spacing: .5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-shadow: 1px 1px 0 rgba(62, 46, 31, .45);
    }
    [data-px="boss"] .px-ver {
      flex: none;
      padding: 1px 5px 2px;
      background: var(--px-paper-light);
      color: var(--px-accent-dark);
      border: 2px solid var(--px-ink);
      box-shadow: 2px 2px 0 rgba(62, 46, 31, .35);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: .5px;
      line-height: 1.3;
      white-space: nowrap;
      text-shadow: none;
    }
    [data-px="boss"] .px-winbtns { display: flex; align-items: center; gap: 6px; flex: none; }
    [data-px="boss"] .px-iconbtn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      margin: 0;
      padding: 0;
      background: var(--px-paper-light);
      color: var(--px-ink);
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 2px 2px 0 rgba(62, 46, 31, .35);
      font-family: var(--px-font);
      line-height: 1;
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-iconbtn:hover { background: var(--px-accent-soft); color: var(--px-accent-dark); }
    [data-px="boss"] .px-iconbtn:active { transform: translate(2px, 2px); box-shadow: 0 0 0 rgba(0, 0, 0, 0); }
    [data-px="boss"] .px-updatebtn {
      height: 28px;
      margin: 0;
      padding: 0 7px;
      background: var(--px-paper-light);
      color: var(--px-ink);
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 2px 2px 0 rgba(62, 46, 31, .35);
      font-family: var(--px-font);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: .2px;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-updatebtn:hover { background: var(--px-accent-soft); color: var(--px-accent-dark); }
    [data-px="boss"] .px-updatebtn:active { transform: translate(2px, 2px); box-shadow: 0 0 0 rgba(0, 0, 0, 0); }
    [data-px="boss"] .px-updatebtn:disabled { opacity: .6; cursor: wait; }
    [data-px="boss"] .px-updatebtn.px-updatebtn-new { background: var(--px-gold-soft); color: var(--px-gold-dark); border-color: var(--px-ink); }

    /* ===== 面板主体 ===== */
    [data-px="boss"] .px-body { padding: 12px 14px 14px; }

    /* 状态条 */
    [data-px="boss"] .px-status {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 38px;
      margin: 0 0 10px;
      padding: 8px 10px;
      background: var(--px-paper-deep);
      border: 2px solid var(--px-line-dark);
      box-shadow: inset 0 2px 0 rgba(62, 46, 31, .06);
      color: var(--px-ink-soft);
      font-size: 12px;
      font-weight: 700;
      line-height: 1.3;
    }
    [data-px="boss"] .px-status svg { flex: none; }
    [data-px="boss"] .px-status.px-status-running { background: var(--px-accent-soft); border-color: var(--px-accent); color: var(--px-accent-dark); }
    [data-px="boss"] .px-status.px-status-stopped { background: var(--px-red-soft); border-color: #E2A49C; color: var(--px-red-dark); }
    [data-px="boss"] .px-dots { display: inline-flex; gap: 3px; margin-left: 2px; }
    [data-px="boss"] .px-dots i { display: block; width: 5px; height: 5px; background: var(--px-accent-dark); animation: px-blink 1.05s steps(1) infinite; }
    [data-px="boss"] .px-dots i:nth-child(2) { animation-delay: .35s; }
    [data-px="boss"] .px-dots i:nth-child(3) { animation-delay: .7s; }

    /* 提示条 */
    [data-px="boss"] .px-tip {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0 0 10px;
      padding: 6px 9px;
      background: var(--px-gold-soft);
      border: 2px solid #E7C56B;
      color: #7A5A10;
      font-size: 11px;
      font-weight: 700;
      line-height: 1.45;
    }
    [data-px="boss"] .px-tip svg { flex: none; color: #B8860B; }

    /* ===== 页面防呆提示（仅职位页可用） ===== */
    [data-px="boss"] .px-pageguard {
      display: none;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 7px;
      margin: 0 0 10px;
      padding: 7px 8px;
      border: 2px solid var(--px-line-dark);
      background: var(--px-paper-deep);
      color: var(--px-ink-soft);
      font-size: 11px;
      font-weight: 700;
      line-height: 1.45;
      word-break: break-all;
    }
    [data-px="boss"] .px-pageguard > svg { flex: none; }
    [data-px="boss"] .px-pageguard-text { flex: 1 1 calc(100% - 22px); min-width: 0; }
    [data-px="boss"] .px-pageguard-text b { display: inline-block; font-size: 10px; font-weight: 800; color: inherit; white-space: nowrap; }
    [data-px="boss"] .px-pageguard.px-pageguard-ok { background: var(--px-green-soft); border-color: #8FC9A0; color: var(--px-green-dark); }
    [data-px="boss"] .px-pageguard.px-pageguard-warn { background: var(--px-red-soft); border-color: #E2A49C; color: var(--px-red-dark); }
    [data-px="boss"] .px-pageguard-go {
      flex: none;
      height: 24px;
      margin: 0 0 0 auto;
      padding: 0 7px;
      background: var(--px-paper-light);
      color: var(--px-ink);
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 2px 2px 0 var(--px-shadow);
      font-family: var(--px-font);
      font-size: 10px;
      font-weight: 800;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      outline: none;
    }
    [data-px="boss"] .px-pageguard-go:hover { background: var(--px-accent-soft); color: var(--px-accent-dark); }
    [data-px="boss"] .px-pageguard-go:active { transform: translate(1px, 1px); box-shadow: none; }
    [data-px="boss"] .px-btn:disabled,
    [data-px="boss"] .px-btn.px-btn-disabled { opacity: .55; cursor: not-allowed; }

    /* 像素按钮 */
    [data-px="boss"] .px-actions { display: flex; gap: 10px; margin: 0 0 10px; }
    [data-px="boss"] .px-btn {
      flex: 1;
      display: block;
      width: 100%;
      margin: 0;
      padding: 9px 6px 10px;
      background: var(--px-accent-btn);
      color: #fff;
      border: 3px solid var(--px-ink);
      border-radius: 0;
      box-shadow: inset 0 3px 0 rgba(255, 255, 255, .30), inset 0 -3px 0 rgba(0, 0, 0, .16), 3px 3px 0 rgba(62, 46, 31, .40);
      font-family: var(--px-font);
      font-size: 13.5px;
      font-weight: 800;
      letter-spacing: 1px;
      line-height: 1.2;
      text-align: center;
      text-shadow: 1px 1px 0 rgba(62, 46, 31, .45);
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-btn:hover { filter: brightness(1.08); }
    [data-px="boss"] .px-btn:active { transform: translate(3px, 3px); box-shadow: inset 0 2px 0 rgba(255, 255, 255, .18), inset 0 -2px 0 rgba(0, 0, 0, .14), 0 0 0 rgba(0, 0, 0, 0); }
    [data-px="boss"] .px-btn svg { margin-right: 5px; vertical-align: -2px; }
    [data-px="boss"] .px-btn-stop { background: var(--px-red); }
    [data-px="boss"] .px-btn-block { width: 100%; }

    /* 统计格子 */
    [data-px="boss"] .px-stats {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      margin: 0 0 10px;
      background: var(--px-paper-light);
      border: 2px solid var(--px-ink);
      box-shadow: 3px 3px 0 var(--px-shadow);
    }
    [data-px="boss"] .px-stat {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-width: 0;
      padding: 7px 3px 6px;
      border-right: 2px solid var(--px-line);
    }
    [data-px="boss"] .px-stat:last-child { border-right: none; }
    [data-px="boss"] .px-stat svg { flex: none; }
    [data-px="boss"] .px-stat-body { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; line-height: 1.05; }
    [data-px="boss"] .px-stat-num { font-size: 15px; font-weight: 800; letter-spacing: .5px; white-space: nowrap; }
    [data-px="boss"] .px-stat-label { margin-top: 2px; font-size: 9.5px; font-weight: 700; letter-spacing: .5px; color: var(--px-ink-soft); white-space: nowrap; }
    [data-px="boss"] .px-stat-ok { background: var(--px-green-soft); }
    [data-px="boss"] .px-stat-ok .px-stat-num { color: var(--px-green-dark); }
    [data-px="boss"] .px-stat-fail { background: var(--px-red-soft); }
    [data-px="boss"] .px-stat-fail .px-stat-num { color: var(--px-red-dark); }
    [data-px="boss"] .px-stat-skip { background: var(--px-gold-soft); }
    [data-px="boss"] .px-stat-skip .px-stat-num { color: var(--px-gold-dark); }
    [data-px="boss"] .px-stat-prog { background: var(--px-accent-soft); }
    [data-px="boss"] .px-stat-prog .px-stat-num { color: var(--px-accent-dark); }

    /* 日志窗口 */
    [data-px="boss"] .px-log {
      height: 172px;
      max-height: 180px;
      margin: 0;
      padding: 7px 9px;
      overflow-y: auto;
      overflow-x: hidden;
      background: var(--px-paper-light);
      border: 2px solid var(--px-line-dark);
      box-shadow: inset 2px 2px 0 rgba(62, 46, 31, .06);
      color: var(--px-ink-soft);
      font-size: 11px;
      font-weight: 600;
      line-height: 1.62;
      word-break: break-word;
    }
    [data-px="boss"] .px-log:empty::before {
      content: "— 暂无投递记录 —";
      display: block;
      padding-top: 62px;
      color: var(--px-ink-faint);
      font-weight: 700;
      letter-spacing: 1px;
      text-align: center;
    }
    [data-px="boss"] .px-log-line { padding: 3px 0; border-bottom: 1px dashed var(--px-line); }
    [data-px="boss"] .px-log-line:last-child { border-bottom: none; }
    [data-px="boss"] .px-log-line svg { margin-right: 3px; vertical-align: -2px; }

    /* ===== 设置面板 ===== */
    [data-px="boss"] .px-settings {
      margin: 0;
      padding: 12px 14px 14px;
      border-top: 2px dashed var(--px-line-dark);
    }
    [data-px="boss"] .px-section-title {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0 0 12px;
      padding: 5px 8px;
      background: var(--px-accent-soft);
      border: 2px solid var(--px-accent);
      box-shadow: 2px 2px 0 var(--px-shadow);
      color: var(--px-accent-dark);
      font-size: 12.5px;
      font-weight: 800;
      letter-spacing: .8px;
    }
    [data-px="boss"] .px-section-title svg { flex: none; }
    [data-px="boss"] .px-field { margin: 0 0 10px; }
    [data-px="boss"] .px-label {
      display: block;
      margin: 0 0 4px;
      color: var(--px-ink);
      font-size: 12px;
      font-weight: 700;
      line-height: 1.45;
    }
    [data-px="boss"] .px-label::before {
      content: "";
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-right: 5px;
      vertical-align: 1px;
      background: var(--px-accent);
      box-shadow: 0 0 0 1px var(--px-ink);
    }
    [data-px="boss"] .px-hint { color: var(--px-ink-faint); font-size: 10.5px; font-weight: 500; }
    [data-px="boss"] .px-input,
    [data-px="boss"] .px-textarea {
      display: block;
      width: 100%;
      height: auto;
      min-height: 0;
      margin: 0;
      padding: 7px 8px;
      background: var(--px-paper-light);
      border: 2px solid var(--px-line-dark);
      border-radius: 0;
      box-shadow: inset 2px 2px 0 rgba(62, 46, 31, .07);
      color: var(--px-ink);
      font-family: var(--px-font);
      font-size: 12.5px;
      font-weight: 700;
      line-height: 1.45;
      outline: none;
      -webkit-appearance: none;
      appearance: none;
    }
    [data-px="boss"] .px-textarea { resize: vertical; font-weight: 600; }
    [data-px="boss"] .px-textarea::-webkit-resizer { background: transparent; }
    [data-px="boss"] .px-input::placeholder,
    [data-px="boss"] .px-textarea::placeholder { color: var(--px-ink-faint); font-weight: 500; opacity: 1; }
    [data-px="boss"] .px-input:focus,
    [data-px="boss"] .px-textarea:focus {
      background: #FFFFFF;
      border-color: var(--px-accent);
      box-shadow: inset 2px 2px 0 rgba(62, 46, 31, .07), 0 0 0 2px var(--px-accent-soft);
    }
    [data-px="boss"] .px-row { display: flex; align-items: center; gap: 8px; }
    [data-px="boss"] .px-row .px-input { flex: 1; }
    [data-px="boss"] .px-tilde { flex: none; color: var(--px-ink-faint); font-weight: 800; }
    [data-px="boss"] .px-checkrow {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0 0 12px;
      color: var(--px-ink-soft);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    [data-px="boss"] .px-checkbox {
      flex: none;
      width: 18px;
      height: 18px;
      margin: 0;
      padding: 0;
      background-color: var(--px-paper-light);
      background-repeat: no-repeat;
      background-position: center;
      background-size: 12px 12px;
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 2px 2px 0 var(--px-shadow);
      cursor: pointer;
      outline: none;
      -webkit-appearance: none;
      appearance: none;
    }
    [data-px="boss"] .px-checkbox:checked {
      background-color: var(--px-accent);
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2016%2016%22%20shape-rendering%3D%22crispEdges%22%3E%3Cpath%20fill%3D%22%23FFFFFF%22%20d%3D%22M13%203h2v1h-2zM12%204h3v1h-3zM11%205h3v1h-3zM10%206h3v1h-3zM1%207h2v1h-2zM9%207h3v1h-3zM1%208h3v1h-3zM8%208h3v1h-3zM2%209h3v1h-3zM7%209h3v1h-3zM3%2010h6v1h-6zM4%2011h4v1h-4zM5%2012h2v1h-2z%22%2F%3E%3C%2Fsvg%3E");
    }
    [data-px="boss"] .px-save-tip {
      margin-top: 8px;
      color: var(--px-green-dark);
      font-size: 12px;
      font-weight: 800;
      text-align: center;
    }
    [data-px="boss"] .px-save-tip svg { margin-right: 4px; vertical-align: -2px; }

    /* ===== 像素调试台 ===== */
    [data-px="boss"] .px-debugwindow {
      position: fixed;
      bottom: 16px;
      left: 16px;
      z-index: 999999;
      width: 440px;
      max-width: calc(100vw - 32px);
      overflow: hidden;
      background: var(--px-paper);
      border: 3px solid var(--px-ink);
      outline: 2px solid var(--px-accent);
      outline-offset: 3px;
      box-shadow: 7px 7px 0 var(--px-shadow);
      color: var(--px-ink);
      font-family: var(--px-font);
      font-size: 11px;
      line-height: 1.5;
      text-align: left;
    }
    [data-px="boss"] .px-debug-head {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 9px;
      background: var(--px-accent);
      border-bottom: 3px solid var(--px-ink);
      color: #fff;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: .8px;
      user-select: none;
    }
    [data-px="boss"] .px-debug-head svg { flex: none; }
    [data-px="boss"] .px-debug-head.px-clickable { cursor: pointer; }
    [data-px="boss"] .px-debug-led {
      flex: none;
      width: 8px;
      height: 8px;
      margin-left: 2px;
      background: #B9F26B;
      border: 2px solid var(--px-ink);
      animation: px-led 1.4s steps(1) infinite;
    }
    [data-px="boss"] .px-debug-meta {
      margin-left: auto;
      overflow: hidden;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .5px;
      opacity: .92;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    [data-px="boss"] .px-debug-toggle { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; margin-left: 2px; }
    [data-px="boss"] .px-debug-body {
      max-height: 280px;
      padding: 8px 10px;
      overflow-y: auto;
      background: var(--px-paper-light);
      color: var(--px-ink-soft);
      user-select: text;
      word-break: break-word;
    }
    [data-px="boss"] .px-dbg-line { padding: 1px 0; }
    [data-px="boss"] .px-dbg-line svg { margin: 0 2px; vertical-align: -2px; }
    [data-px="boss"] .px-dbg-sep { overflow: hidden; color: var(--px-line-dark); letter-spacing: -1px; white-space: nowrap; user-select: none; }

    /* ===== 调试台隐藏按钮 ===== */
    [data-px="boss"] .px-debug-close {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      margin: 0 0 0 2px;
      padding: 0;
      background: var(--px-paper-light);
      color: var(--px-ink);
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 1px 1px 0 rgba(62, 46, 31, .35);
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-debug-close:hover { background: var(--px-accent-soft); color: var(--px-accent-dark); }
    [data-px="boss"] .px-debug-close:active { transform: translate(1px, 1px); box-shadow: none; }
    [data-px="boss"] .px-debug-close svg { flex: none; }

    /* ===== 最小化为像素小徽章 ===== */
    [data-px="boss"] .px-minchip { display: none; }
    [data-px="boss"] .px-window.px-min {
      box-sizing: border-box;
      width: 48px;
      height: 48px;
      max-height: none;
      overflow: hidden;
      box-shadow: 4px 4px 0 var(--px-shadow);
    }
    [data-px="boss"] .px-window.px-min > .px-titlebar,
    [data-px="boss"] .px-window.px-min > .px-body,
    [data-px="boss"] .px-window.px-min > .px-settings { display: none !important; }
    [data-px="boss"] .px-window.px-min > .px-minchip {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      background: var(--px-accent-soft);
      color: var(--px-accent-dark);
      border: none;
      border-radius: 0;
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-window.px-min > .px-minchip:hover { background: var(--px-accent); color: #fff; }
    [data-px="boss"] .px-minchip .px-min-plus { position: absolute; right: 3px; bottom: 2px; display: inline-flex; }

    /* ===== 日志标题栏 & 复制按钮 ===== */
    [data-px="boss"] .px-loghead {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 2px 0 4px;
      padding: 0 2px;
      color: var(--px-ink-soft);
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: .8px;
    }
    [data-px="boss"] .px-loghead-label { display: inline-flex; align-items: center; gap: 5px; }
    [data-px="boss"] .px-copybtn,
    [data-px="boss"] .px-debug-copy {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      gap: 4px;
      margin: 0;
      padding: 0 6px;
      background: var(--px-paper-light);
      color: var(--px-ink);
      border: 2px solid var(--px-ink);
      border-radius: 0;
      box-shadow: 2px 2px 0 var(--px-shadow);
      font-family: var(--px-font);
      font-size: 10px;
      font-weight: 700;
      line-height: 1;
      letter-spacing: .4px;
      cursor: pointer;
      outline: none;
      transition: none;
      white-space: nowrap;
    }
    [data-px="boss"] .px-copybtn { height: 20px; }
    [data-px="boss"] .px-debug-copy { height: 18px; margin-left: 2px; padding: 0 5px; font-size: 9.5px; font-weight: 800; box-shadow: 1px 1px 0 rgba(62, 46, 31, .35); }
    [data-px="boss"] .px-copybtn:hover,
    [data-px="boss"] .px-debug-copy:hover { background: var(--px-accent-soft); color: var(--px-accent-dark); border-color: var(--px-ink); }
    [data-px="boss"] .px-copybtn:active,
    [data-px="boss"] .px-debug-copy:active { transform: translate(1px, 1px); box-shadow: none; }
    [data-px="boss"] .px-copybtn.px-copied,
    [data-px="boss"] .px-debug-copy.px-copied { background: var(--px-green-soft); color: var(--px-green-dark); border-color: var(--px-ink); }
    [data-px="boss"] .px-copybtn.px-copy-fail,
    [data-px="boss"] .px-debug-copy.px-copy-fail { background: var(--px-red-soft); color: var(--px-red-dark); border-color: var(--px-ink); }
    [data-px="boss"] .px-copybtn svg,
    [data-px="boss"] .px-debug-copy svg { flex: none; }

    [data-px="boss"] .px-resetpos {
      display: block;
      width: 100%;
      margin: 8px 0 0;
      padding: 6px 8px;
      background: transparent;
      color: var(--px-ink-soft);
      border: 2px dashed var(--px-line-dark);
      border-radius: 0;
      box-shadow: none;
      font-family: var(--px-font);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: .4px;
      cursor: pointer;
      outline: none;
      transition: none;
    }
    [data-px="boss"] .px-resetpos:hover { background: var(--px-paper-deep); color: var(--px-ink); border-color: var(--px-ink); }
    [data-px="boss"] .px-resetpos:active { transform: translate(1px, 1px); }
    /* ===== 悬浮拖动 & 悬浮球 ===== */
    [data-px="boss"] .px-titlebar { cursor: grab; touch-action: none; }
    [data-px="boss"] .px-window.px-dragging .px-titlebar { cursor: grabbing; }
    [data-px="boss"] .px-window.px-dragging { box-shadow: 4px 4px 0 var(--px-shadow); }
    [data-px="boss"] .px-window.px-min > .px-minchip { touch-action: none; cursor: grab; }
    [data-px="boss"] .px-window.px-dragging > .px-minchip { cursor: grabbing; }
    [data-px="boss"] .px-debug-head { cursor: grab; touch-action: none; }
    [data-px="boss"] .px-debugwindow.px-dragging .px-debug-head { cursor: grabbing; }
    [data-px="boss"] .px-debug-head button { cursor: pointer; }

    @keyframes px-blink { 0%, 40% { opacity: 1; } 41%, 100% { opacity: .18; } }
    @keyframes px-led { 0%, 55% { opacity: 1; } 56%, 100% { opacity: .35; } }
    @media (max-width: 920px) { [data-px="boss"] .px-debugwindow { width: 330px; } }`;
    const PX_SPRITES = {
        robot: { pal: { K: '#0B3B37', T: '#17BFAE', L: '#8DEBE2', W: '#FFFFFF', Y: '#FFD95A', D: '#0A2C29' }, rows: '................/.......KK......./.......KK......./......KYYK....../.KKKKKKKKKKKKKK./.KTTTTTTTTTTTTK./.KTKTTTTTTTTKTK./.KTKDDDDDDDDKTK./.KTKDWWDDWWDKTK./.KTKDWWDDWWDKTK./.KTKDDDDDDDDKTK./.KTKTTTTTTTTKTK./.KTKTTKYYKTTKTK./.KTTTTTTTTTTTTK./.KKKKKKKKKKKKKK./................' },
        fox: { pal: { K: '#5A2A12', O: '#FF8A3D', L: '#FFC08A', W: '#FFF7EC', N: '#3B2A20' }, rows: '................/..KK........KK../.KOOOK....KOOOK./.KOLLOK..KOLLOK./.KOOOOOKKOOOOOK./.KOOOOOOOOOOOOK./.KOOKKOOOOKKOOK./.KOOKKOOOOKKOOK./.KOOOOOOOOOOOOK./.KOOWWOOOOWWOOK./.KOOWWWKKWWWOOK./.KOWWWWNNWWWWOK./..KOWWWNNWWWOK../...KKOWWWWOKK.../.....KKKKKK...../................' },
        gear: { rows: '................/.....KK..KK...../.....KKKKKK...../..KKKKKKKKKKKK../..KKKKKKKKKKKK../..KKKK....KKKK../.KKKKK....KKKKK./.KKKKK....KKKKK./.KKKKK....KKKKK./.KKKKK....KKKKK./..KKKK....KKKK../..KKKKKKKKKKKK../..KKKKKKKKKKKK../.....KKKKKK...../.....KK..KK...../................' },
        minus: { rows: '................/................/................/................/................/................/...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../................/................/................/................/................/................' },
        plus: { rows: '................/................/................/................/......KKKK....../......KKKK....../......KKKK....../..KKKKKKKKKKKK../..KKKKKKKKKKKK../..KKKKKKKKKKKK../..KKKKKKKKKKKK../......KKKK....../......KKKK....../......KKKK....../................/................' },
        play: { rows: '................/................/....KK........../....KKKK......../....KKKKKK....../....KKKKKKKK..../....KKKKKKKKKK../....KKKKKKKKKKKK/....KKKKKKKKKKKK/....KKKKKKKKKK../....KKKKKKKK..../....KKKKKK....../....KKKK......../....KK........../................/................' },
        stop: { rows: '................/................/...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../...KKKKKKKKKK.../................/................/................' },
        check: { rows: '................/................/................/.............KK./............KKK./...........KKK../..........KKK.../.KK......KKK..../.KKK....KKK...../..KKK..KKK....../...KKKKKK......./....KKKK......../.....KK........./................/................/................' },
        cross: { rows: '................/................/..KK........KK../..KKK......KKK../...KKK....KKK.../....KKK..KKK..../.....KKKKKK...../......KKKK....../......KKKK....../.....KKKKKK...../....KKK..KKK..../...KKK....KKK.../..KKK......KKK../..KK........KK../................/................' },
        arrowRight: { rows: '................/................/................/.........KK...../..........KK..../...........KK.../............KK../KKKKKKKKKKKKKKK./KKKKKKKKKKKKKKK./............KK../...........KK.../..........KK..../.........KK...../................/................/................' },
        list: { rows: '................/..KKKKKKKKKKKK../..K..........K../..K.KKKKKKKK.K../..K..........K../..K.KKKKKKKK.K../..K..........K../..K.KKKKKK...K../..K..........K../..K.KKKKKKKK.K../..K..........K../..KKKKKKKKKKKK../................/................/................/................' },
        save: { rows: '................/..KKKKKKKKKKK.../..KKKKKKKKKKKK../..KKKK....KKKK../..KKKK....KKKK../..KKKK....KKKK../..KKKKKKKKKKKK../..KKKKKKKKKKKK../..KKKKKKKKKKKK../..KK........KK../..KK.KKKKKK.KK../..KK........KK../..KK.KKKKKK.KK../..KK........KK../..KKKKKKKKKKKK../..KKKKKKKKKKKK..' },
        bug: { rows: '................/..KK........KK../...KK......KK.../....KK....KK..../....KKKKKKKK..../...KKKKKKKKKK.../.KKKKKKKKKKKKKK./.KKK.KKKKKK.KKK./..KKKKKKKKKKKK../.KKKK.KKKK.KKKK./.KKKKKKKKKKKKKK./..KKKKKKKKKKKK../.KKK.KKKKKK.KKK./.KKK.KKKKKK.KKK./..KK........KK../................' },
        hourglass: { rows: '................/..KKKKKKKKKKKK../...KK......KK.../....KK....KK..../.....KK..KK...../......KKKK....../.......KK......./.......KK......./......KKKK....../.....KK..KK...../....KK....KK..../...KK......KK.../..KKKKKKKKKKKK../..KKKKKKKKKKKK../................/................' },
        bolt: { rows: '................/.........KKKK.../........KKKK..../.......KKKK...../......KKKK....../.....KKKKKKKK.../....KKKKKKKK..../...KKKKKKKK...../.......KKKK...../......KKKK....../.....KKKK......./....KKKK......../...KKK........../................/................/................' },
        warn: { rows: '................/.......KK......./......KKKK....../......K..K....../.....KK..KK...../.....KK..KK...../....KK....KK..../....KK....KK..../...KKK....KKK.../...KK......KK.../..KKKK....KKKK../..KK........KK../.KKKK......KKKK./.KKKKKKKKKKKKKK./..KKKKKKKKKKKK../................' },
        info: { rows: '................/..KKKKKKKKKKKK../..K..........K../..K....KK....K../..K....KK....K../..K..........K../..K....KK....K../..K....KK....K../..K....KK....K../..K....KK....K../..K....KK....K../..K..........K../..KKKKKKKKKKKK../................/................/................' },
        triDown: { rows: '................/................/................/..KKKKKKKKKKKK../..KKKKKKKKKKKK../...KKKKKKKKKK.../....KKKKKKKK..../.....KKKKKK...../......KKKK....../.......KK......./................/................/................/................/................/................' },
        copy: { rows: '................/..KKKKKKKKK...../..K.......K...../..K.......K...../..K...KKKKKKKKK./..K...K.......K./..K...K.......K./..K...K.......K./..KKKKKK......K./......K.......K./......K.......K./......K.......K./......K.......K./......KKKKKKKKK./................/................' },
        triRight: { rows: '................/................/....KK........../....KKKK......../....KKKKKK....../....KKKKKKKK..../....KKKKKKKKKK../....KKKKKKKKKKKK/....KKKKKKKKKKKK/....KKKKKKKKKK../....KKKKKKKK..../....KKKKKK....../....KKKK......../....KK........../................/................' },
    };
    const PX_ICON_CACHE = {};
    const PX_EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu;

    function pxIcon(name, size, color) {
        const sp = PX_SPRITES[name];
        if (!sp) return '';
        size = size || 16;
        const key = name + '|' + size + '|' + (color || '');
        if (PX_ICON_CACHE[key]) return PX_ICON_CACHE[key];
        const pal = sp.pal || {};
        const rows = sp.rows.split('/');
        const paths = {};
        for (let y = 0; y < rows.length; y++) {
            const row = rows[y];
            let x = 0;
            while (x < row.length) {
                const ch = row[x];
                if (ch === '.') { x++; continue; }
                let w = 1;
                while (x + w < row.length && row[x + w] === ch) w++;
                const c = (ch === 'K' && color) ? color : (pal[ch] || color || 'currentColor');
                paths[c] = (paths[c] || '') + 'M' + x + ' ' + y + 'h' + w + 'v1h-' + w + 'z';
                x += w;
            }
        }
        let body = '';
        for (const c in paths) body += '<path fill="' + c + '" d="' + paths[c] + '"/>';
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex:none">' + body + '</svg>';
        PX_ICON_CACHE[key] = svg;
        return svg;
    }

    function pxEscapeHtml(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function pxFormatText(text) {
        let s = pxEscapeHtml(text);
        s = s.replace(/\u2705/g, pxIcon('check', 12, '#2C7A41'))
             .replace(/\u274C/g, pxIcon('cross', 12, '#A8352C'))
             .replace(/\u26A0\uFE0F?/g, pxIcon('warn', 12, '#96670A'));
        return s.replace(PX_EMOJI_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
    }

    function pxDebugLinesHtml(lines) {
        return lines.map(function (l) {
            const raw = String(l).trim();
            const cls = /^[─━\-=_]{3,}$/.test(raw) ? 'px-dbg-line px-dbg-sep' : 'px-dbg-line';
            return '<div class="' + cls + '">' + pxFormatText(l) + '</div>';
        }).join('');
    }

    function pxCopyBtnHtml(id, cls, label, title, iconSize) {
        const c = cls || 'px-copybtn';
        const txt = label || '复制';
        return '<button id="' + id + '" class="' + c + '" type="button" title="' + (title || txt) + '" aria-label="' + (title || txt) + '">' + pxIcon('copy', iconSize || 11) + '<span>' + txt + '</span></button>';
    }
    function pxAttachCopy(btn, getText) {
        if (!btn) return;
        const orig = btn.innerHTML;
        btn.dataset.pxCopyOrig = orig;
        let timer = null;
        function flash(html, cls) {
            btn.innerHTML = html;
            btn.classList.remove('px-copied', 'px-copy-fail');
            btn.classList.add(cls);
            clearTimeout(timer);
            timer = setTimeout(function () {
                btn.innerHTML = orig;
                btn.classList.remove('px-copied', 'px-copy-fail');
            }, 1500);
        }
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            e.preventDefault();
            const text = (typeof getText === 'function' ? getText() : '') || '';
            if (!text) { flash(pxIcon('warn', 11, '#96670A') + '<span>暂无内容</span>', 'px-copy-fail'); return; }
            const ok = function () { flash(pxIcon('check', 11, '#2C7A41') + '<span>已复制</span>', 'px-copied'); };
            const bad = function () { flash(pxIcon('warn', 11, '#96670A') + '<span>复制失败</span>', 'px-copy-fail'); };
            const fallbackCopy = function () {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
                    document.body.appendChild(ta);
                    ta.select();
                    ta.setSelectionRange(0, ta.value.length);
                    const r = document.execCommand('copy');
                    document.body.removeChild(ta);
                    return r;
                } catch (err) { return false; }
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(ok).catch(function () { fallbackCopy() ? ok() : bad(); });
            } else {
                fallbackCopy() ? ok() : bad();
            }
        });
    }

    // ===================== 版本检测与 GitHub 更新 =====================
    const CURRENT_VERSION = '6.1.0';
    const UPDATE_REPO = 'shanhai-meng/boss-auto-apply';
    const UPDATE_BRANCH = 'main';
    const UPDATE_SOURCES = [
        { type: 'json', url: 'https://raw.githubusercontent.com/' + UPDATE_REPO + '/' + UPDATE_BRANCH + '/version.json' },
        { type: 'json', url: 'https://fastly.jsdelivr.net/gh/' + UPDATE_REPO + '@' + UPDATE_BRANCH + '/version.json' },
        { type: 'json', url: 'https://cdn.jsdelivr.net/gh/' + UPDATE_REPO + '@' + UPDATE_BRANCH + '/version.json' },
        { type: 'api', url: 'https://api.github.com/repos/' + UPDATE_REPO + '/contents/version.json?ref=' + UPDATE_BRANCH }
    ];
    let updatePendingCommand = '';

    function pxWriteClipboard(text) {
        return new Promise(function (resolve) {
            function fallback() {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
                    document.body.appendChild(ta);
                    ta.select();
                    ta.setSelectionRange(0, ta.value.length);
                    const ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                    resolve(!!ok);
                } catch (e) { resolve(false); }
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function () { resolve(true); }).catch(fallback);
            } else fallback();
        });
    }

    function pxParseVersion(v) {
        return String(v || '0').replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    }

    function pxCompareVersion(a, b) {
        const pa = pxParseVersion(a), pb = pxParseVersion(b);
        const n = Math.max(pa.length, pb.length);
        for (let i = 0; i < n; i++) {
            const x = pa[i] || 0, y = pb[i] || 0;
            if (x > y) return 1;
            if (x < y) return -1;
        }
        return 0;
    }

    async function pxFetchUpdateJson(src) {
        const url = src.url + (src.url.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
        const opts = { cache: 'no-store' };
        if (typeof AbortController === 'function') {
            const ctrl = new AbortController();
            opts.signal = ctrl.signal;
            setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 8000);
        }
        const resp = await fetch(url, opts);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        let data = await resp.json();
        if (src.type === 'api') {
            const raw = atob(String(data.content || '').replace(/\s/g, ''));
            const bytes = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
            data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        }
        if (!data || typeof data !== 'object') throw new Error('版本信息格式错误');
        return data;
    }

    async function pxFetchLatestVersionInfo() {
        // 扩展环境优先走 background service worker（不受页面 CORS/CSP 影响）
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
            const bgResp = await new Promise(function (resolve) {
                try {
                    chrome.runtime.sendMessage({ type: 'AUTO_APPLY_CHECK_UPDATE' }, function (resp) {
                        if (chrome.runtime.lastError) resolve(null);
                        else resolve(resp || null);
                    });
                } catch (e) { resolve(null); }
            });
            if (bgResp && bgResp.ok && bgResp.info) return bgResp.info;
        }
        let lastErr = null;
        for (let i = 0; i < UPDATE_SOURCES.length; i++) {
            try { return await pxFetchUpdateJson(UPDATE_SOURCES[i]); }
            catch (e) { lastErr = e; }
        }
        throw lastErr || new Error('无法连接更新服务器');
    }

    async function checkUpdate() {
        const btn = document.getElementById('boss-check-update-btn');
        if (!btn || btn.dataset.busy === '1') return;
        if (updatePendingCommand) {
            btn.disabled = true;
            const ok = await pxWriteClipboard(updatePendingCommand);
            btn.disabled = false;
            if (ok) {
                addLog('📋 已复制更新命令，粘贴到终端执行，更新后重启「自动投递浏览器」');
                btn.textContent = '已复制';
                setTimeout(function () { if (updatePendingCommand) btn.textContent = '复制更新命令'; }, 1800);
            } else {
                addLog('⚠️ 自动复制失败，请手动执行：' + updatePendingCommand);
                btn.textContent = '再点复制';
            }
            return;
        }
        btn.dataset.busy = '1';
        btn.disabled = true;
        const oldText = btn.textContent;
        btn.textContent = '检测中...';
        try {
            const info = await pxFetchLatestVersionInfo();
            const meta = info || {};
            const latest = String(meta.version || '').trim();
            if (!latest) throw new Error('远程版本号为空');
            const notes = String(meta.notes || '').trim();
            const cmd = String((info && info.updateCommand) || ('curl -fsSL https://raw.githubusercontent.com/' + UPDATE_REPO + '/' + UPDATE_BRANCH + '/bootstrap.sh | bash')).trim();
            if (pxCompareVersion(latest, CURRENT_VERSION) > 0) {
                updatePendingCommand = cmd;
                addLog('⬆️ 发现新版本 v' + latest + '（当前 v' + CURRENT_VERSION + '）');
                if (notes) addLog('   📝 ' + notes);
                addLog('   👉 再点一次「复制更新命令」，粘贴到终端执行');
                if (info && info.repoUrl) addLog('   🔗 ' + info.repoUrl);
                debugLog('⬆️ 发现新版本: v' + latest + '，更新命令: ' + cmd);
                btn.textContent = '复制更新命令';
                btn.classList.add('px-updatebtn-new');
                btn.title = '点击复制更新命令';
            } else {
                addLog('✅ 当前已是最新版本 v' + CURRENT_VERSION);
                debugLog('✅ 检测更新完成，远程版本 v' + latest);
                btn.textContent = '已是最新';
                setTimeout(function () { if (btn.dataset.busy !== '1' && !updatePendingCommand) btn.textContent = oldText || '检测更新'; }, 1800);
            }
        } catch (e) {
            addLog('⚠️ 检测更新失败：' + (e && e.message ? e.message : '网络错误'));
            debugLog('⚠️ 检测更新失败: ' + (e && e.stack ? e.stack : e));
            btn.textContent = '重试检测';
            setTimeout(function () { if (btn.dataset.busy !== '1' && !updatePendingCommand && btn.textContent === '重试检测') btn.textContent = oldText || '检测更新'; }, 2500);
        } finally {
            btn.dataset.busy = '0';
            btn.disabled = false;
        }
    }

    function pxInjectStyle() {
        if (document.getElementById(PX_STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = PX_STYLE_ID;
        st.textContent = PX_CSS;
        (document.head || document.documentElement).appendChild(st);
    }

    // ===================== 页面防呆：仅 BOSS「职位」页可用 =====================
    const BOSS_JOBS_URL = 'https://www.zhipin.com/web/geek/jobs';
    function isBossJobsPage() {
        try {
            const u = new URL(window.location.href);
            if (u.hostname.toLowerCase() !== 'www.zhipin.com') return false;
            // 只校验路径，忽略 ?query / #hash 等查询参数
            const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
            return path === '/web/geek/jobs';
        } catch (e) { return false; }
    }
    let pxGuardRendered = null;
    let pxGuardLogged = null;
    function refreshBossPageGuard() {
        const ok = isBossJobsPage();
        const box = document.getElementById('boss-pageguard');
        if (box && pxGuardRendered !== ok) {
            pxGuardRendered = ok;
            box.style.display = 'flex';
            box.className = 'px-pageguard ' + (ok ? 'px-pageguard-ok' : 'px-pageguard-warn');
            if (ok) {
                box.innerHTML = pxIcon('check', 13, '#2C7A41') + '<span class="px-pageguard-text">已就绪：当前是 BOSS「职位」页，可以开始投递</span>';
            } else {
                box.innerHTML = pxIcon('warn', 13, '#A8352C') + '<span class="px-pageguard-text">请先打开 BOSS「职位」页<br><b>' + BOSS_JOBS_URL + '</b></span><button type="button" class="px-pageguard-go">去职位页</button>';
                const go = box.querySelector('.px-pageguard-go');
                if (go) go.addEventListener('click', function () { window.location.href = BOSS_JOBS_URL; });
            }
        }
        const startBtn = document.getElementById('boss-start-btn');
        if (startBtn) {
            startBtn.disabled = !ok;
            startBtn.classList.toggle('px-btn-disabled', !ok);
            const label = startBtn.querySelector('span');
            if (label) label.textContent = ok ? '开始投递' : '请先打开职位页';
            startBtn.title = ok ? '开始投递' : ('仅在 BOSS「职位」页可用：' + BOSS_JOBS_URL);
        }
        const st = document.getElementById('boss-status');
        if (st && !running && !stopRequested) {
            st.setAttribute('data-state', '');
            pxRenderStatus(st);
        }
        if (pxGuardLogged !== ok) {
            pxGuardLogged = ok;
            if (ok) addLog('✅ 页面正确：当前是 BOSS「职位」页，可以开始投递');
            else addLog('⚠️ 当前页面不是 BOSS「职位」页，请先打开：' + BOSS_JOBS_URL);
        }
    }

    function pxRenderStatus(el) {
        if (!el) return;
        const state = (!running && !stopRequested) ? 'idle' : ((stopRequested && !running) ? 'stopped' : 'running');
        if (el.getAttribute('data-state') === state) return;
        el.setAttribute('data-state', state);
        el.className = 'px-status px-status-' + state;
        if (state === 'idle') {
            const pageOk = (typeof isBossJobsPage === 'function') ? isBossJobsPage() : true;
            el.innerHTML = pageOk
                ? pxIcon('hourglass', 14) + '<span>等待开始...</span>'
                : pxIcon('warn', 14) + '<span>请先打开职位页</span>';
        } else if (state === 'stopped') {
            el.innerHTML = pxIcon('stop', 14) + '<span>已停止</span>';
        } else {
            el.innerHTML = pxIcon('bolt', 14) + '<span>正在投递中</span><span class="px-dots"><i></i><i></i><i></i></span>';
        }
    }

    // ===================== 调试面板 =====================
    function createDebugPanel() {
        pxInjectStyle();
        if (document.getElementById('boss-debug-panel')) return;
        const d = document.createElement('div');
        d.id = 'boss-debug-panel';
        d.setAttribute('data-px', 'boss');
        d.style.display = CONFIG.showDebug ? 'block' : 'none';
        d.innerHTML = `
        <div class="px-debugwindow">
            <div class="px-debug-head">${pxIcon('bug', 13)}<span>调试台</span><span class="px-debug-led"></span><span class="px-debug-meta">BOSS v6.2.0</span>${pxCopyBtnHtml('boss-copy-debug-btn', 'px-debug-copy', '复制', '复制调试台日志', 10)}<button id="boss-debug-close" class="px-debug-close" type="button" title="隐藏调试台（可在配置里重新打开）" aria-label="隐藏调试台">${pxIcon('cross', 11)}</button></div>
            <div id="boss-debug-inner" class="px-debug-body"></div>
        </div>`;
        document.body.appendChild(d);

        const closeBtn = document.getElementById('boss-debug-close');
        if (closeBtn) closeBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            const dp = document.getElementById('boss-debug-panel');
            if (dp) dp.style.display = 'none';
            CONFIG.showDebug = false;
            const cb = document.getElementById('cfg-show-debug');
            if (cb) cb.checked = false;
            saveConfig();
        });
        pxAttachCopy(document.getElementById('boss-copy-debug-btn'), function () { return debugLines.join('\n'); });

        const dbgWin = d.querySelector('.px-debugwindow');
        const dbgHead = d.querySelector('.px-debug-head');
        if (dbgHead) dbgHead.title = '按住拖动调试台';
        pxApplyFloatKind(dbgWin, 'debug');
        pxAttachFloatDrag(dbgHead, dbgWin, { kind: 'debug', ignoreInteractive: true });
    }

    function debugLog(msg) {
        const t = new Date();
        const ts = [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
        const ms = String(t.getMilliseconds()).padStart(3, '0');
        const line = ts + '.' + ms + ' ' + msg;
        debugLines.push(line);
        if (debugLines.length > 80) debugLines.shift();
        const el = document.getElementById('boss-debug-inner');
        if (el) {
            el.innerHTML = pxDebugLinesHtml(debugLines);
            el.scrollTop = el.scrollHeight;
        }
    }
    function addLog(msg) {
        const t = new Date();
        const ts = [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
        logLines.push(ts + ' ' + msg);
        if (logLines.length > 100) logLines.shift();
        updatePanel();
    }

    // ===================== 悬浮窗拖动 & 悬浮球位置 =====================
    const PX_POS_KEY = 'boss_px_float_pos_v1';
    function pxLoadFloatPos() {
        try {
            const o = JSON.parse(localStorage.getItem(PX_POS_KEY) || '{}');
            return (o && typeof o === 'object') ? o : {};
        } catch (e) { return {}; }
    }
    function pxSaveFloatPos(kind, pos) {
        if (!pos || !isFinite(pos.left) || !isFinite(pos.top)) return;
        try {
            const o = pxLoadFloatPos();
            o[kind] = { left: Math.round(pos.left), top: Math.round(pos.top) };
            localStorage.setItem(PX_POS_KEY, JSON.stringify(o));
        } catch (e) {}
    }
    function pxViewport() {
        return {
            w: document.documentElement.clientWidth || window.innerWidth || 0,
            h: document.documentElement.clientHeight || window.innerHeight || 0
        };
    }
    function pxClampFloatPos(left, top, w, h) {
        const vp = pxViewport();
        const m = 4;
        const maxLeft = Math.max(m, vp.w - w - m);
        const maxTop = Math.max(m, vp.h - h - m);
        return {
            left: Math.round(Math.min(Math.max(left, m), maxLeft)),
            top: Math.round(Math.min(Math.max(top, m), maxTop))
        };
    }
    function pxSetFloatPos(el, pos) {
        if (!el || !pos) return;
        el.style.left = Math.round(pos.left) + 'px';
        el.style.top = Math.round(pos.top) + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
    }
    function pxClearFloatPos(el) {
        if (!el) return;
        el.style.left = '';
        el.style.top = '';
        el.style.right = '';
        el.style.bottom = '';
    }
    function pxReadFloatPos(el) {
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), top: Math.round(r.top) };
    }
    function pxApplyFloatKind(el, kind) {
        if (!el) return;
        const saved = pxLoadFloatPos()[kind];
        if (!saved || !isFinite(saved.left) || !isFinite(saved.top)) {
            pxClearFloatPos(el);
            return;
        }
        pxSetFloatPos(el, saved);
        pxClampFloatEl(el);
    }
    function pxClampFloatEl(el) {
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const p = pxClampFloatPos(r.left, r.top, r.width, r.height);
        if (p.left !== Math.round(r.left) || p.top !== Math.round(r.top)) pxSetFloatPos(el, p);
    }
    function pxSnapFloatPos(pos, el) {
        const vp = pxViewport();
        const w = el.offsetWidth || 48, h = el.offsetHeight || 48;
        const m = 4, snap = 18;
        let left = pos.left, top = pos.top;
        if (left <= m + snap) left = m;
        else if (left + w >= vp.w - m - snap) left = vp.w - w - m;
        if (top <= m + snap) top = m;
        else if (top + h >= vp.h - m - snap) top = vp.h - h - m;
        return pxClampFloatPos(left, top, w, h);
    }
    function pxMoveDebugBy(dx, dy) {
        const dbg = document.querySelector('#boss-debug-panel .px-debugwindow');
        const wrap = document.getElementById('boss-debug-panel');
        if (!dbg || !wrap || wrap.style.display === 'none') return;
        const r = dbg.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const pos = pxClampFloatPos(r.left + dx, r.top + dy, r.width, r.height);
        pxSetFloatPos(dbg, pos);
        pxSaveFloatPos('debug', pos);
    }
    function pxAttachFloatDrag(handle, target, opts) {
        if (!handle || !target) return;
        opts = opts || {};
        let active = false, moved = false, pointerId = null;
        let startX = 0, startY = 0, startLeft = 0, startTop = 0;
        const onDown = function (e) {
            if (active) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            const t = e.target;
            if (opts.ignoreInteractive && t && t.closest && t.closest('button, input, textarea, select, a, [data-px-nodrag]')) return;
            if (opts.ignoreSelector && t && t.closest && t.closest(opts.ignoreSelector)) return;
            const rect = target.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            startX = e.clientX; startY = e.clientY;
            startLeft = rect.left; startTop = rect.top;
            active = true; moved = false; pointerId = e.pointerId;
            try { handle.setPointerCapture(pointerId); } catch (err) {}
        };
        const onMove = function (e) {
            if (!active || e.pointerId !== pointerId) return;
            const dx = e.clientX - startX, dy = e.clientY - startY;
            if (!moved) {
                if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
                moved = true;
                target.classList.add('px-dragging');
                document.documentElement.style.cursor = 'grabbing';
            }
            e.preventDefault();
            const pos = pxClampFloatPos(startLeft + dx, startTop + dy, target.offsetWidth, target.offsetHeight);
            pxSetFloatPos(target, pos);
        };
        const finish = function (e) {
            if (!active || (e && e.pointerId !== undefined && e.pointerId !== pointerId)) return;
            active = false;
            try { handle.releasePointerCapture(pointerId); } catch (err) {}
            target.classList.remove('px-dragging');
            document.documentElement.style.cursor = '';
            if (!moved) return;
            let pos = pxReadFloatPos(target);
            if (opts.snapEdges) {
                pos = pxSnapFloatPos(pos, target);
                pxSetFloatPos(target, pos);
            }
            handle._pxDragMoved = true;
            setTimeout(function () { handle._pxDragMoved = false; }, 150);
            pxSaveFloatPos(opts.kind, pos);
            if (opts.onDrop) opts.onDrop(pos, { dx: pos.left - startLeft, dy: pos.top - startTop });
        };
        handle.addEventListener('pointerdown', onDown);
        handle.addEventListener('pointermove', onMove, { passive: false });
        handle.addEventListener('pointerup', finish);
        handle.addEventListener('pointercancel', finish);
    }

    // ===================== 主控制面板 =====================
    function createPanel() {
        pxInjectStyle();
        if (document.getElementById('boss-apply-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'boss-apply-panel';
        panel.setAttribute('data-px', 'boss');
        panel.innerHTML = `
        <div id="boss-panel-inner" class="px-window">
            <div class="px-titlebar">
                <div class="px-brand">
                    <span class="px-emblem">${pxIcon('robot', 22)}</span>
                    <span class="px-title">BOSS自动投递</span>
                    <span class="px-ver">v6.2.0</span>
                </div>
                <div class="px-winbtns">
                    <button id="boss-check-update-btn" class="px-updatebtn" type="button" title="检测 GitHub 新版本">检测更新</button>
                    <button id="boss-settings-btn" class="px-iconbtn" title="投递配置" aria-label="投递配置">${pxIcon('gear', 15)}</button>
                    <button id="boss-minimize-btn" class="px-iconbtn" title="最小化" aria-label="最小化">${pxIcon('minus', 15)}</button>
                </div>
            </div>

            <button id="boss-restore-btn" class="px-minchip" type="button" title="展开 BOSS自动投递" aria-label="展开 BOSS自动投递">${pxIcon('robot', 26)}<span class="px-min-plus">${pxIcon('plus', 9)}</span></button>

            <div id="boss-body" class="px-body">
                <div id="boss-pageguard" class="px-pageguard" style="display:none;"></div>
                <div id="boss-status" class="px-status px-status-idle" data-state="idle">${pxIcon('hourglass', 14)}<span>等待开始...</span></div>

                <div class="px-actions">
                    <button id="boss-start-btn" class="px-btn px-btn-go">${pxIcon('play', 14)}<span>开始投递</span></button>
                    <button id="boss-stop-btn" class="px-btn px-btn-stop" style="display:none;">${pxIcon('stop', 14)}<span>停止</span></button>
                </div>

                <div class="px-stats">
                    <div class="px-stat px-stat-ok">${pxIcon('check', 14)}<span class="px-stat-body"><span id="boss-success" class="px-stat-num">0</span><span class="px-stat-label">成功</span></span></div>
                    <div class="px-stat px-stat-fail">${pxIcon('cross', 14)}<span class="px-stat-body"><span id="boss-fail" class="px-stat-num">0</span><span class="px-stat-label">失败</span></span></div>
                    <div class="px-stat px-stat-skip">${pxIcon('arrowRight', 14)}<span class="px-stat-body"><span id="boss-skip" class="px-stat-num">0</span><span class="px-stat-label">跳过</span></span></div>
                    <div class="px-stat px-stat-prog">${pxIcon('list', 14)}<span class="px-stat-body"><span id="boss-progress" class="px-stat-num">0/${CONFIG.maxJobs}</span><span class="px-stat-label">进度</span></span></div>
                </div>

                <div class="px-loghead"><span class="px-loghead-label">${pxIcon('list', 12)}<span>输出日志</span></span>${pxCopyBtnHtml('boss-copy-log-btn', 'px-copybtn', '复制', '复制输出日志', 11)}</div>
                <div id="boss-log" class="px-log"></div>
            </div>

            <div id="boss-settings-panel" class="px-settings" style="display:none;">
                <div class="px-section-title">${pxIcon('gear', 14)}<span>投递配置</span></div>

                <div class="px-field">
                    <label class="px-label" for="cfg-max-jobs">最大投递数量</label>
                    <input id="cfg-max-jobs" class="px-input" type="number" min="1" max="200" placeholder="30">
                </div>

                <div class="px-field">
                    <label class="px-label" for="cfg-min-delay">投递间隔（秒）</label>
                    <div class="px-row">
                        <input id="cfg-min-delay" class="px-input" type="number" min="1" max="60" placeholder="最短(秒)">
                        <span class="px-tilde">~</span>
                        <input id="cfg-max-delay" class="px-input" type="number" min="1" max="120" placeholder="最长(秒)">
                    </div>
                </div>

                <div class="px-field">
                    <label class="px-label" for="cfg-min-salary">最低薪资（K，0=不限）</label>
                    <input id="cfg-min-salary" class="px-input" type="number" min="0" placeholder="如: 10 表示10K以上">
                </div>

                <div class="px-field">
                    <label class="px-label" for="cfg-include">目标方向关键词 <span class="px-hint">（只投包含这些词的职位，留空=全部投递，多个用逗号分隔）</span></label>
                    <textarea id="cfg-include" class="px-textarea" rows="2" placeholder="如: 运维,Linux,DevOps,云计算"></textarea>
                </div>

                <div class="px-field">
                    <label class="px-label" for="cfg-exclude">剔除关键词 <span class="px-hint">（包含这些词则跳过，多个用逗号分隔）</span></label>
                    <textarea id="cfg-exclude" class="px-textarea" rows="2" placeholder="如: 销售,实习,外包,驻场,外派"></textarea>
                </div>

                <div class="px-field">
                    <label class="px-label" for="cfg-greetings">打招呼语 <span class="px-hint">（多条则随机选一条，每行一条）</span></label>
                    <textarea id="cfg-greetings" class="px-textarea" rows="3" placeholder="每行一条打招呼语"></textarea>
                </div>

                <label class="px-checkrow" for="cfg-show-debug">
                    <input id="cfg-show-debug" class="px-checkbox" type="checkbox">
                    <span>显示调试台（左下角）</span>
                </label>

                <button id="boss-save-cfg" class="px-btn px-btn-block">${pxIcon('save', 14)}<span>保存配置</span></button>
                <div id="boss-save-tip" class="px-save-tip" style="display:none;">${pxIcon('check', 13, '#2C7A41')}<span>已保存！</span></div>
                                <button id="boss-reset-pos-btn" class="px-resetpos" type="button" title="恢复悬浮窗、悬浮球和调试台的默认位置">重置悬浮窗位置</button>
            </div>
        </div>`;
        document.body.appendChild(panel);
        pxAttachCopy(document.getElementById('boss-copy-log-btn'), function () { return logLines.join('\n'); });
        const updateBtnEl = document.getElementById('boss-check-update-btn');
        if (updateBtnEl) updateBtnEl.addEventListener('click', function (ev) { ev.stopPropagation(); checkUpdate(); });

        // 悬浮窗拖动（标题栏）/ 悬浮球拖动（最小化徽章）
        const winEl = document.getElementById('boss-panel-inner');
        const titlebarEl = winEl.querySelector('.px-titlebar');
        const chipEl = document.getElementById('boss-restore-btn');
        titlebarEl.title = '按住拖动悬浮窗';
        chipEl.title = '点击展开 · 按住拖动';
        pxApplyFloatKind(winEl, 'win');
        pxAttachFloatDrag(titlebarEl, winEl, {
            kind: 'win',
            ignoreInteractive: true,
            onDrop: function (pos, delta) { pxMoveDebugBy(delta.dx, delta.dy); }
        });
        pxAttachFloatDrag(chipEl, winEl, { kind: 'ball', snapEdges: true });
        window.addEventListener('resize', function () {
            const w = document.getElementById('boss-panel-inner');
            if (!w) return;
            const r = w.getBoundingClientRect();
            if (r.width <= 0) return;
            const p = pxClampFloatPos(r.left, r.top, r.width, r.height);
            if (p.left !== Math.round(r.left) || p.top !== Math.round(r.top)) {
                pxSetFloatPos(w, p);
                pxSaveFloatPos(w.classList.contains('px-min') ? 'ball' : 'win', p);
            }
            const dw = document.querySelector('#boss-debug-panel .px-debugwindow');
            const wrap = document.getElementById('boss-debug-panel');
            if (dw && wrap && wrap.style.display !== 'none') pxClampFloatEl(dw);
        });

        // 绑定事件
        document.getElementById('boss-start-btn').addEventListener('click', startApply);
        document.getElementById('boss-stop-btn').addEventListener('click', () => {
            stopRequested = true;
            addLog('⏹ 用户手动停止');
        });
        function toggleBossMinimize(ev) {
            if (ev && ev.currentTarget && ev.currentTarget._pxDragMoved) return;
            const win = document.getElementById('boss-panel-inner');
            const b = document.getElementById('boss-body');
            const sp = document.getElementById('boss-settings-panel');
            const btn = document.getElementById('boss-minimize-btn');
            const isMin = win.classList.toggle('px-min');
            b.style.display = isMin ? 'none' : 'block';
            sp.style.display = 'none';
            btn.innerHTML = pxIcon(isMin ? 'plus' : 'minus', 15);
            btn.title = isMin ? '展开' : '最小化';
            if (isMin) {
                const saved = pxLoadFloatPos();
                if (saved.ball && isFinite(saved.ball.left) && isFinite(saved.ball.top)) {
                    pxApplyFloatKind(win, 'ball');
                    pxSetFloatPos(win, pxSnapFloatPos(pxReadFloatPos(win), win));
                    pxSaveFloatPos('ball', pxReadFloatPos(win));
                } else {
                    const p = pxClampFloatPos(pxReadFloatPos(win).left, pxReadFloatPos(win).top, win.offsetWidth, win.offsetHeight);
                    pxSetFloatPos(win, p);
                }
            } else {
                const saved = pxLoadFloatPos();
                if (saved.win && isFinite(saved.win.left) && isFinite(saved.win.top)) {
                    pxApplyFloatKind(win, 'win');
                } else {
                    const r = win.getBoundingClientRect();
                    const p = pxClampFloatPos(r.left, r.top, r.width, r.height);
                    pxSetFloatPos(win, p);
                    pxSaveFloatPos('win', p);
                }
            }
        }
        document.getElementById('boss-minimize-btn').addEventListener('click', toggleBossMinimize);
        document.getElementById('boss-restore-btn').addEventListener('click', toggleBossMinimize);
        document.getElementById('boss-settings-btn').addEventListener('click', () => {
            const sp = document.getElementById('boss-settings-panel');
            const isShowing = sp.style.display !== 'none';
            if (!isShowing) {
                fillSettingsPanel();
            }
            sp.style.display = isShowing ? 'none' : 'block';
        });
        document.getElementById('boss-save-cfg').addEventListener('click', saveSettingsPanel);

        document.getElementById('boss-reset-pos-btn').addEventListener('click', function () {
            try { localStorage.removeItem(PX_POS_KEY); } catch (e) {}
            pxClearFloatPos(document.getElementById('boss-panel-inner'));
            const dw = document.querySelector('#boss-debug-panel .px-debugwindow');
            if (dw) pxClearFloatPos(dw);
            const rb = document.getElementById('boss-reset-pos-btn');
            if (rb) {
                rb.textContent = '✓ 已恢复默认位置';
                setTimeout(function () { rb.textContent = '重置悬浮窗位置'; }, 1500);
            }
        });
    }
    function fillSettingsPanel() {
        document.getElementById('cfg-max-jobs').value = CONFIG.maxJobs;
        document.getElementById('cfg-min-delay').value = Math.round(CONFIG.minDelay / 1000);
        document.getElementById('cfg-max-delay').value = Math.round(CONFIG.maxDelay / 1000);
        document.getElementById('cfg-min-salary').value = CONFIG.minSalaryK || 0;
        document.getElementById('cfg-include').value = CONFIG.includeKeywords.join(', ');
        document.getElementById('cfg-exclude').value = CONFIG.excludeKeywords.join(', ');
        document.getElementById('cfg-greetings').value = CONFIG.greetings.join('\n');
        document.getElementById('cfg-show-debug').checked = CONFIG.showDebug;
    }

    function saveSettingsPanel() {
        const parseKwList = str => str.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);

        CONFIG.maxJobs = parseInt(document.getElementById('cfg-max-jobs').value) || 30;
        CONFIG.minDelay = (parseFloat(document.getElementById('cfg-min-delay').value) || 4) * 1000;
        CONFIG.maxDelay = (parseFloat(document.getElementById('cfg-max-delay').value) || 7) * 1000;
        CONFIG.minSalaryK = parseFloat(document.getElementById('cfg-min-salary').value) || 0;
        CONFIG.includeKeywords = parseKwList(document.getElementById('cfg-include').value);
        CONFIG.excludeKeywords = parseKwList(document.getElementById('cfg-exclude').value);
        CONFIG.greetings = document.getElementById('cfg-greetings').value
            .split('\n').map(s => s.trim()).filter(Boolean);
        if (CONFIG.greetings.length === 0) CONFIG.greetings = DEFAULT_CONFIG.greetings;
        CONFIG.showDebug = document.getElementById('cfg-show-debug').checked;

        saveConfig();

        // 更新调试面板可见性
        const dbg = document.getElementById('boss-debug-panel');
        if (dbg) {
            dbg.style.display = CONFIG.showDebug ? 'block' : 'none';
            if (CONFIG.showDebug) pxClampFloatEl(dbg.querySelector('.px-debugwindow'));
        }

        // 更新进度显示
        const pe = document.getElementById('boss-progress');
        if (pe) pe.textContent = '0/' + CONFIG.maxJobs;

        const tip = document.getElementById('boss-save-tip');
        tip.style.display = 'block';
        setTimeout(() => { tip.style.display = 'none'; }, 2000);

        debugLog('⚙️ 配置已保存: maxJobs=' + CONFIG.maxJobs +
            ' delay=' + (CONFIG.minDelay/1000) + '~' + (CONFIG.maxDelay/1000) + 's' +
            ' minSalary=' + CONFIG.minSalaryK + 'K' +
            ' include=[' + CONFIG.includeKeywords.join(',') + ']' +
            ' exclude=[' + CONFIG.excludeKeywords.join(',') + ']');
    }

    function updatePanel() {
        pxRenderStatus(document.getElementById('boss-status'));
        const se = document.getElementById('boss-success');
        const fe = document.getElementById('boss-fail');
        const sk = document.getElementById('boss-skip');
        const pe = document.getElementById('boss-progress');
        if (se) se.textContent = appliedCount;
        if (fe) fe.textContent = failedCount;
        if (sk) sk.textContent = skippedCount;
        if (pe) pe.textContent = appliedCount + '/' + CONFIG.maxJobs;
        const le = document.getElementById('boss-log');
        if (le) {
            le.innerHTML = [...logLines].reverse().map(l =>
                '<div class="px-log-line">' + pxFormatText(l) + '</div>'
            ).join('');
        }
    }
    // ===================== 弹窗清理 =====================
    async function clearAllPopups() {
        let closed = false;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
        await delay(300, 500);

        const closeSelectors = [
            '.job-detail-close', '[class*="close"]',
            '[class*="dialog"] [class*="close"]',
            '[class*="modal"] [class*="close"]',
            '.icon-close', '[class*="popup"] [class*="close"]',
        ];
        for (const sel of closeSelectors) {
            for (const el of document.querySelectorAll(sel)) {
                if (el.closest('[data-px]')) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    el.click(); closed = true;
                    await delay(200, 400);
                }
            }
        }

        for (const el of document.querySelectorAll('button, a, span, div')) {
            if (el.closest('[data-px]')) continue;
            const text = el.textContent.trim();
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && text.length < 20) {
                if (text.includes('留在此页') || text.includes('继续沟通') || text.includes('我知道了') || text.includes('关闭')) {
                    if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.closest('button') || el.closest('a') || getComputedStyle(el).cursor === 'pointer') {
                        el.click(); closed = true;
                        await delay(400, 700);
                    }
                }
            }
        }

        const bossDebug = document.getElementById('boss-debug-panel');
        for (const d of document.querySelectorAll('div[style*="position: fixed"], div[style*="z-index"]')) {
            if (['boss-panel-inner','boss-apply-panel','boss-debug-panel','boss-debug-inner'].includes(d.id)) continue;
            if (bossDebug && (d === bossDebug || bossDebug.contains(d) || d.contains(bossDebug))) continue;
            const style = d.getAttribute('style') || '';
            if (style.includes('position: fixed') || style.includes('position:fixed')) {
                const z = getComputedStyle(d).zIndex;
                if (z && parseInt(z) > 100) {
                    d.style.display = 'none'; closed = true;
                }
            }
        }

        if (closed) await delay(400, 800);
        return closed;
    }

    function hasBlockingOverlay() {
        for (const ov of document.querySelectorAll('[class*="mask"],[class*="overlay"],[class*="dialog-mask"],[class*="modal-mask"],[class*="layer-mask"]')) {
            const rect = ov.getBoundingClientRect();
            if (rect.width > 100 && rect.height > 100 && getComputedStyle(ov).display !== 'none') return true;
        }
        for (const p of document.querySelectorAll('[class*="dialog"],[class*="modal"],[class*="popup"]')) {
            const rect = p.getBoundingClientRect();
            if (rect.width > 200 && rect.height > 100 && getComputedStyle(p).display !== 'none') return true;
        }
        return false;
    }

    function waitForElement(selector, timeout = 8000) {
        return new Promise(resolve => {
            const el = document.querySelector(selector);
            if (el) return resolve(el);
            const obs = new MutationObserver(() => {
                const el = document.querySelector(selector);
                if (el) { obs.disconnect(); resolve(el); }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { obs.disconnect(); resolve(document.querySelector(selector)); }, timeout);
        });
    }

    // ===================== 核心投递逻辑 =====================
    async function startApply() {
        if (running) return;
        if (!isBossJobsPage()) {
            addLog('⛔ 当前页面不是 BOSS「职位」页，无法开始投递');
            addLog('👉 请打开：' + BOSS_JOBS_URL);
            refreshBossPageGuard();
            return;
        }
        running = true;
        stopRequested = false;
        appliedCount = 0;
        failedCount = 0;
        skippedCount = 0;
        stuckAttempts = 0;
        appliedJobs.clear();
        logLines = [];

        const startBtn = document.getElementById('boss-start-btn');
        const stopBtn = document.getElementById('boss-stop-btn');
        if (startBtn) startBtn.style.display = 'none';
        if (stopBtn) stopBtn.style.display = 'block';

        // 关闭设置面板
        const sp = document.getElementById('boss-settings-panel');
        if (sp) sp.style.display = 'none';

        addLog('🚀 开始投递 目标' + CONFIG.maxJobs + '个');
        if (CONFIG.includeKeywords.length > 0) addLog('🎯 白名单: ' + CONFIG.includeKeywords.join(', '));
        if (CONFIG.excludeKeywords.length > 0) addLog('🚫 黑名单: ' + CONFIG.excludeKeywords.join(', '));
        if (CONFIG.minSalaryK > 0) addLog('💰 最低薪资: ' + CONFIG.minSalaryK + 'K');
        debugLog('🚀 startApply() 已执行');

    while (appliedCount < CONFIG.maxJobs && !stopRequested) {
        if (hasBlockingOverlay()) {
            addLog('🧹 检测到弹窗，清理中...');
            await clearAllPopups();
            await delay(1000, 2000);
        }

        const cards = document.querySelectorAll('.job-card-wrap .job-card-box');
        if (cards.length === 0) {
            addLog('⏳ 等待职位卡片加载...');
            await delay(2000, 3000);
            continue;
        }

        addLog('📄 本页 ' + cards.length + ' 个职位');

        // 记录本轮遍历前已处理数，用于检测是否本页所有卡片都处理完了
        const appliedCountBefore = appliedJobs.size;

        for (let i = 0; i < cards.length && appliedCount < CONFIG.maxJobs && !stopRequested; i++) {
                if (hasBlockingOverlay()) {
                    await clearAllPopups();
                    await delay(500, 1000);
                }

                const card = cards[i];
                const nameEl = card.querySelector('.job-name');
                const companyEl = card.querySelector('.company-name a, .company-name');
                const salaryEl = card.querySelector('.salary');
                const jobTitle = nameEl ? nameEl.textContent.trim() : '';
                const company = companyEl ? companyEl.textContent.trim() : '';
                const salary = salaryEl ? salaryEl.textContent.trim() : '';

                if (!jobTitle) continue;

                // 优先用职位链接作为唯一标识，避免同名不同岗位被误判为重复
                const linkEl = card.querySelector('a[href*="/job_detail/"]') || card.querySelector('a[href]');
                const jobUrl = linkEl ? linkEl.getAttribute('href') : '';
                // 用 jobUrl（唯一）或 jobTitle+company+salary 的组合作为 key
                const jobKey = jobUrl || (jobTitle + '|' + company + '|' + salary);
                if (appliedJobs.has(jobKey)) {
                    debugLog('⏭️ 已处理过，跳过: ' + jobTitle + (company ? ' · ' + company : ''));
                    continue;
                }
                appliedJobs.add(jobKey);

                // ★ 关键词过滤检查 ★
                const check = shouldApply(jobTitle, company, salary);
                if (!check.pass) {
                    skippedCount++;
                    addLog('⏭️ 跳过: ' + check.reason);
                    updatePanel();
                    continue;
                }

                addLog('📩 [' + (appliedCount + 1) + '/' + CONFIG.maxJobs + '] ' + jobTitle +
                    (company ? ' · ' + company : '') + (salary ? ' ' + salary : ''));

                try {
                    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    await delay(800, 1500);
                    card.click();
                    await delay(500, 1000);

                    const detailPanel = await waitForElement('.job-detail, [class*="job-detail"]', 6000);
                    if (!detailPanel) {
                        addLog('   ⚠️ 详情未出现，跳过');
                        failedCount++;
                        continue;
                    }

                    await delay(1000, 2000);

                    let chatBtn = document.querySelector('.op-btn-chat') || document.querySelector('[class*="btn-chat"]');
                    if (!chatBtn) {
                        for (const btn of detailPanel.querySelectorAll('button, a')) {
                            const text = btn.textContent.trim();
                            if (text.includes('沟通') || text.includes('立即沟通')) {
                                chatBtn = btn; break;
                            }
                        }
                    }

                    if (!chatBtn) {
                        addLog('   ⚠️ 未找到沟通按钮');
                        await clearAllPopups();
                        failedCount++;
                        updatePanel();
                        continue;
                    }

                    addLog('   🖱️ 点击沟通...');
                    chatBtn.click();
                    await delay(3000, 5000);

                    let dialogHandled = false;
                    const stayEl = await waitForElement('.btn-sub, [class*="dialog"] button, [class*="modal"] button, [class*="confirm"]', 3000);
                    if (stayEl) {
                        for (const btn of document.querySelectorAll('[class*="dialog"] button, [class*="modal"] button, [class*="popup"] button, [class*="confirm"], .btn-sub, .btn-primary')) {
                            const text = btn.textContent.trim();
                            if (text.includes('留在此页') || text.includes('继续沟通') || text.includes('发送') || text.includes('确认')) {
                                btn.click();
                                addLog('   💬 确认: "' + text.substring(0, 12) + '"');
                                dialogHandled = true;
                                await delay(2000, 3500);
                                break;
                            }
                        }
                    }

                    if (!dialogHandled) {
                        for (const el of document.querySelectorAll('button, a, span, div')) {
                            const text = el.textContent.trim();
                            if ((text.includes('留在此页') || text.includes('继续沟通')) && text.length < 20) {
                                el.click(); dialogHandled = true;
                                await delay(2000, 3500);
                                break;
                            }
                        }
                    }

                    await delay(1000, 2000);

                    const chatTextarea = document.querySelector('.chat-input textarea')
                        || document.querySelector('[class*="chat-input"] textarea')
                        || document.querySelector('.chat-input input');

                    if (chatTextarea) {
                        const greeting = getRandomGreeting();
                        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')
                            || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
                        if (nativeSetter && nativeSetter.set) {
                            nativeSetter.set.call(chatTextarea, greeting);
                        } else {
                            chatTextarea.value = greeting;
                        }
                        chatTextarea.dispatchEvent(new Event('input', { bubbles: true }));
                        chatTextarea.dispatchEvent(new Event('change', { bubbles: true }));
                        await delay(500, 1000);

                        const sendBtn = document.querySelector('.chat-submit-btn') || document.querySelector('[class*="submit-btn"]');
                        if (sendBtn) sendBtn.click();
                        else chatTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

                        await delay(1000, 2000);
                        addLog('   ✅ 投递成功！');
                        appliedCount++;
                    } else if (dialogHandled) {
                        addLog('   ✅ 投递成功（确认弹窗）');
                        appliedCount++;
                    } else {
                        addLog('   ℹ️ 可能已投递');
                        appliedCount++;
                    }

                    await clearAllPopups();
                    await delay(300, 500);

                } catch (e) {
                    addLog('   ❌ ' + e.message.substring(0, 50));
                    debugLog('   ❌ 异常: ' + e.message);
                    failedCount++;
                    await clearAllPopups();
                    await delay(1000, 2000);
                }

                updatePanel();
                const waitSec = Math.round((CONFIG.minDelay + Math.random() * (CONFIG.maxDelay - CONFIG.minDelay)) / 1000);
                addLog('   ⏳ 等待 ' + waitSec + 's...');
                await delay(CONFIG.minDelay, CONFIG.maxDelay);
            }

        if (appliedCount < CONFIG.maxJobs && !stopRequested) {
            // 检测本轮for循环是否没有新增任何待处理卡片（全部已处理过），强制翻页/加载更多
            const noNewCards = appliedJobs.size === appliedCountBefore;
            const nextPage = findNextPage();
            if (nextPage) {
                addLog('📄 翻页...');
                nextPage.click();
                await delay(3000, 5000);
                await waitForElement('.job-card-box', 8000);
            } else {
                // 无下一页，尝试滚动加载
                addLog('📜 滚动加载更多...');
                const hasMore = await loadMoreJobs();
                if (hasMore) {
                    await delay(2000, 3000);
                } else {
                    // ★★★ 卡死兜底：滚动到底仍无新职位，尝试刷新重试 ★★★
                    const stuckCount = await handleStuck(noNewCards);
                    if (stuckCount === false) {
                        // handleStuck 返回 false 表示彻底无法继续
                        addLog('✅ 没有更多职位了');
                        break;
                    }
                    // handleStuck 返回 true 表示成功换到了新职位，继续
                }
            }
        }
        }

        running = false;
        if (startBtn) startBtn.style.display = 'block';
        if (stopBtn) stopBtn.style.display = 'none';
        addLog('━━━━━━━━━━━━━━━━━━━━');
        addLog('🎉 完成！✅' + appliedCount + ' ❌' + failedCount + ' ⏭️' + skippedCount);
        updatePanel();
    }

    function findNextPage() {
        const pages = document.querySelectorAll('.options-pages a');
        if (pages.length > 0) {
            const last = pages[pages.length - 1];
            const cls = last.className || '';
            if (!cls.includes('disabled') && !cls.includes('active') && !cls.includes('current')) return last;
        }
        const pageNext = document.querySelector('.page-next:not(.disabled)');
        if (pageNext) return pageNext;
        return null;
    }

    async function loadMoreJobs() {
        const scrollContainer = document.querySelector('.search-job-result') || document.documentElement;
        const prevCount = document.querySelectorAll('.job-card-wrap .job-card-box').length;
        for (let i = 0; i < 4; i++) {
            scrollContainer.scrollTop = scrollContainer.scrollHeight;
            window.scrollTo(0, document.body.scrollHeight);
            await delay(800, 1200);
        }
        await delay(1500, 2500);
        const finalCount = document.querySelectorAll('.job-card-wrap .job-card-box').length;
        debugLog('📜 滚动: ' + prevCount + ' → ' + finalCount);
        if (finalCount > prevCount) return true;
        const endMarker = document.querySelector('.job-ending, .search-job-end, [class*="no-more"], [class*="end-tip"]');
        if (endMarker) return false;
        return false;
    }

    // ★★★ 卡死兜底：滚动到底仍无新职位时，依次尝试刷新、重新搜索 ★★★
    // 返回 true 表示已成功换到新职位（继续循环），返回 false 表示彻底放弃
    async function handleStuck(noNewCards) {
        stuckAttempts++;
        const attempt = stuckAttempts;

        if (attempt === 1) {
            // 第1次卡死：刷新当前页面
            addLog('🔄 滚动无新职位，刷新页面重试...');
            window.location.reload();
            await delay(6000, 9000);
            await waitForElement('.job-card-box', 10000);
            const afterReload = document.querySelectorAll('.job-card-wrap .job-card-box').length;
            debugLog('🔄 刷新后卡片数: ' + afterReload);
            if (afterReload > 0) {
                addLog('📄 刷新后加载了 ' + afterReload + ' 个职位，继续投递');
                return true;
            }
        }

        if (attempt === 2) {
            // 第2次卡死：尝试点击搜索按钮重新搜索
            addLog('🔍 再次无新职位，尝试重新搜索...');
            // 尝试找搜索按钮或刷新搜索
            const searchBtn = document.querySelector('.btn-search, [class*="search-btn"], button[class*="search"], .search-btn');
            if (searchBtn) {
                searchBtn.click();
                await delay(5000, 8000);
                await waitForElement('.job-card-box', 10000);
                const afterSearch = document.querySelectorAll('.job-card-wrap .job-card-box').length;
                debugLog('🔍 重搜后卡片数: ' + afterSearch);
                if (afterSearch > 0) {
                    addLog('📄 重新搜索后加载了 ' + afterSearch + ' 个职位，继续投递');
                    return true;
                }
            }
            // 如果没找到搜索按钮，尝试强制再刷新一次
            addLog('🔄 刷新页面重试...');
            window.location.reload();
            await delay(6000, 9000);
            await waitForElement('.job-card-box', 10000);
            const afterReload2 = document.querySelectorAll('.job-card-wrap .job-card-box').length;
            if (afterReload2 > 0) {
                addLog('📄 刷新后加载了 ' + afterReload2 + ' 个职位，继续投递');
                return true;
            }
        }

        if (attempt >= 3) {
            // 第3次及以上：彻底放弃
            debugLog('🚫 连续' + attempt + '次卡死，无法继续，退出');
            return false;
        }

        return false;
    }

    // ===================== 调试页面状态 =====================
    function debugPageState() {
        const cards = document.querySelectorAll('.job-card-wrap .job-card-box');
        debugLog('📊 页面: ' + cards.length + '卡片 | 弹窗:' + hasBlockingOverlay() + ' | 成功:' + appliedCount + ' 跳过:' + skippedCount);
    }

    // ===================== 初始化 =====================
    function init() {
        if (document.readyState !== 'complete') { setTimeout(init, 500); return; }
        if (document.getElementById('boss-apply-panel')) return;
        createDebugPanel();
        createPanel();
        fillSettingsPanel();
        addLog('✅ 助手v6.2.0已加载');
        addLog('按住标题栏可拖动悬浮窗，点右上角齿轮配置，点「开始投递」启动');
        refreshBossPageGuard();
        window.addEventListener('popstate', refreshBossPageGuard);
        window.addEventListener('hashchange', refreshBossPageGuard);
        setInterval(function () {
            if (document.getElementById('boss-apply-panel')) refreshBossPageGuard();
        }, 800);
        debugLog('🔧 v6.2.0 初始化完成');
    }

    init();
})();
