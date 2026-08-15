// BloxOff multiplayer + chat (client-side)
// Auto-connects to the WS relay. If the relay is unreachable, the game remains
// playable solo without adding simulated players.
//
// Public API (used by main.js):
//   window.Multiplayer.connect({ name, game }) -> Promise<{ selfId, players }>
//   window.Multiplayer.sendState(pos, rot, vy, game, chat?)
//   window.Multiplayer.sendChat(text)
//   window.Multiplayer.addChat(name, msg, system?) -> DOM
//   window.Multiplayer.setGame(game)
//   window.Multiplayer.onPlayerChange(cb)
//   window.Multiplayer.tickPlayers(dt) // called every frame

(function () {
  const SERVER_PORT = 8000;
  // Try ws://<host>:<port>. If page is served from the same server, this
  // resolves to the current page port, or 8000 by default.
  const WS_URL = (() => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const port = location.port || SERVER_PORT;
    return `${proto}//${location.hostname}:${port}`;
  })();

  const PALETTE = [0x00a2ff, 0xe63946, 0xf4a261, 0x2a9d8f, 0x9b5de5, 0xf15bb5, 0x8ac926, 0xff595e];

  const state = {
    ws: null,
    selfId: null,
    name: 'Guest',
    game: 'obby',
    connected: false,
    remote: new Map(),   // id -> { id, name, character, pos, rot, targetPos, lastSeen, walkPhase }
    listeners: new Set(),
    reconnectTimer: null,
    spawnPos: [0, 1.5, 0]
  };

  const GAME_SPAWNS = {
    obby: [0, 1.5, 0],
    tower: [0, 2.75, 0],
    lava: [-6, 2.75, 0],
    islands: [0, 2.9, 0]
  };

  // main.js creates this group after this file is parsed, so resolve it only
  // when a remote character is actually created.
  const remoteGroup = () => window._remotePlayers || null;

  function notify() { for (const cb of state.listeners) try { cb(); } catch (e) {} }

  function pickColor(seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
    return PALETTE[Math.abs(h) % PALETTE.length];
  }

  function buildRemoteCharacter(name, color) {
    const ch = window.makeCharacter({ nameLabel: name });
    ch.userData.isRemote = true;
    const group = remoteGroup();
    if (group) group.add(ch);
    return ch;
  }

  function disposeRemote(remote) {
    if (!remote || !remote.character) return;
    const group = remoteGroup();
    if (group) group.remove(remote.character);
  }

  // ---------- Chat DOM ----------
  const chatLogEl = () => document.getElementById('chatLog');
  const chatInputEl = () => document.getElementById('chatInput');
  const chatFormEl = () => document.getElementById('chatForm');
  const chatToggleEl = () => document.getElementById('chatToggle');
  const nameModalEl = () => document.getElementById('nameModal');
  const nameInputEl = () => document.getElementById('nameInput');
  const nameHintEl = () => document.getElementById('nameHint');
  const nameSubmitEl = () => document.getElementById('nameSubmit');
  const homeMenuEl = () => document.getElementById('homeMenu');
  const playNowBtnEl = () => document.getElementById('playNowBtn');
  const browseGamesBtnEl = () => document.getElementById('browseGamesBtn');
  const closeSignupEl = () => document.getElementById('closeSignup');
  const playerCountNumEl = () => document.getElementById('playerCountNum');
  const playerCountEl = () => document.getElementById('playerCount');

  function addChat(name, msg, system = false) {
    const log = chatLogEl();
    if (!log) return;
    const el = document.createElement('div');
    el.className = 'chat-msg' + (system ? ' system' : '');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = system ? '· ' + name : (name + ': ');
    const txt = document.createElement('span');
    txt.textContent = msg;
    el.appendChild(who); el.appendChild(txt);
    log.appendChild(el);
    log.classList.add('visible');
    log.scrollTop = log.scrollHeight;
    while (log.childNodes.length > 80) log.removeChild(log.firstChild);
  }

  // ---------- WS lifecycle ----------
  function connect({ name, game }) {
    state.name = name || 'Guest';
    state.game = game || 'obby';

    // Let the player into the game immediately, even if multiplayer is slow
    // or unavailable. The connection can finish in the background.
    const nm = nameModalEl();
    const home = homeMenuEl();
    if (nm) { nm.style.display = 'none'; nm.setAttribute('aria-hidden', 'true'); }
    if (home) { home.style.display = 'none'; home.setAttribute('aria-hidden', 'true'); }

    // Hide modal only after we know if connect succeeded
    return new Promise((resolve) => {
      let resolved = false;
      const tryResolve = (ok) => {
        if (resolved) return; resolved = true;
        resolve(ok);
      };

      const hint = nameHintEl();
      if (hint) { hint.textContent = 'Connecting...'; hint.classList.remove('error','ok'); }

      let ws;
      try { ws = new WebSocket(WS_URL); }
      catch (e) {
        if (hint) { hint.textContent = 'Server unreachable — playing solo.'; hint.classList.add('error'); }
        tryResolve(false);
        return;
      }
      state.ws = ws;

      const connectTimeout = setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          try { ws.close(); } catch {}
          if (hint) { hint.textContent = 'Server unreachable — playing solo.'; hint.classList.add('error'); }
          tryResolve(false);
        }
      }, 2500);

      ws.onopen = () => {
        clearTimeout(connectTimeout);
        state.connected = true;
        if (playerCountEl()) playerCountEl().classList.remove('offline');
        ws.send(JSON.stringify({ t: 'hello', name: state.name, game: state.game }));
        if (hint) { hint.textContent = 'Connected!'; hint.classList.add('ok'); }
        tryResolve(true);
      };
      ws.onmessage = (ev) => {
        let msg; try { msg = JSON.parse(ev.data); } catch { return; }
        handleMessage(msg);
      };
      ws.onerror = () => { /* onclose will follow */ };
      ws.onclose = () => {
        clearTimeout(connectTimeout);
        state.connected = false;
        if (playerCountEl()) playerCountEl().classList.add('offline');
        // mark all remotes as offline; reconnect after a delay
        for (const [id, r] of state.remote) { r.offline = true; }
        if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(() => {
          if (!state.ws || state.ws.readyState === WebSocket.CLOSED) {
            try { connect({ name: state.name, game: state.game }); } catch {}
          }
        }, 3000);
      };
    });
  }

  function handleMessage(msg) {
    if (msg.t === 'welcome') {
      state.selfId = msg.id;
      // Clear existing remotes
      for (const [, r] of state.remote) disposeRemote(r);
      state.remote.clear();
      for (const p of msg.players || []) {
        if (p.id === state.selfId) continue;
        addRemote(p);
      }
      updatePlayerCount();
      notify();
    } else if (msg.t === 'join') {
      addRemote({ id: msg.id, name: msg.name, game: msg.game, pos: msg.pos, rot: 0 });
      addChat(msg.name, 'joined the game', true);
      updatePlayerCount();
      notify();
    } else if (msg.t === 'state') {
      let r = state.remote.get(msg.id);
      if (!r) {
        r = addRemote({ id: msg.id, name: msg.name || 'Guest', game: msg.game, pos: msg.pos, rot: msg.rot });
      }
      if (Array.isArray(msg.pos)) r.targetPos = msg.pos.slice();
      if (typeof msg.rot === 'number') r.targetRot = msg.rot;
      if (typeof msg.game === 'string') r.game = msg.game;
      r.lastSeen = performance.now();
      if (typeof msg.chat === 'string' && msg.chat) {
        addChat(r.name, msg.chat);
      }
    } else if (msg.t === 'chat') {
      addChat(msg.name, msg.msg);
    } else if (msg.t === 'leave') {
      const r = state.remote.get(msg.id);
      if (r) { addChat(r.name, 'left the game', true); disposeRemote(r); state.remote.delete(msg.id); updatePlayerCount(); notify(); }
    }
  }

  function addRemote(p) {
    if (state.remote.has(p.id)) return state.remote.get(p.id);
    const color = pickColor(p.id || p.name);
    const ch = buildRemoteCharacter(p.name || 'Guest', color);
    if (Array.isArray(p.pos) && p.pos.length === 3) ch.position.set(p.pos[0], p.pos[1], p.pos[2]);
    if (typeof p.rot === 'number') ch.rotation.y = p.rot;
    const r = {
      id: p.id,
      name: p.name || 'Guest',
      game: p.game || 'obby',
      character: ch,
      targetPos: Array.isArray(p.pos) ? p.pos.slice() : state.spawnPos.slice(),
      targetRot: typeof p.rot === 'number' ? p.rot : 0,
      walkPhase: 0,
      lastSeen: performance.now(),
      offline: false
    };
    state.remote.set(p.id, r);
    return r;
  }

  function updatePlayerCount() {
    const el = playerCountNumEl();
    if (!el) return;
    const total = state.remote.size + 1; // +1 for self
    el.textContent = total;
  }

  function tickPlayers(dt) {
    // Smoothly interpolate real remote players toward their latest state.
    const lerp = 1 - Math.exp(-12 * dt);
    for (const [, r] of state.remote) {
      const ch = r.character;
      ch.position.x += (r.targetPos[0] - ch.position.x) * lerp;
      ch.position.y += (r.targetPos[1] - ch.position.y) * lerp;
      ch.position.z += (r.targetPos[2] - ch.position.z) * lerp;
      ch.rotation.y += angleDelta(r.targetRot, ch.rotation.y) * lerp;
      r.walkPhase += dt * 4;
      if (ch.userData && ch.userData.setWalk) ch.userData.setWalk(r.walkPhase);
    }
  }

  function angleDelta(target, current) {
    let d = target - current;
    d = ((d + Math.PI) % (2 * Math.PI)) - Math.PI;
    return d;
  }

  // ---------- Outbound ----------
  let lastSentState = 0;
  function sendState(pos, rot, vy, game, chat) {
    if (!state.connected || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now - lastSentState < 50 && !chat) return; // 20 Hz
    lastSentState = now;
    const msg = { t: 'state', id: state.selfId, pos: [pos.x, pos.y, pos.z], rot, vy, game };
    if (chat) msg.chat = chat;
    try { state.ws.send(JSON.stringify(msg)); } catch {}
  }

  function sendChat(text) {
    if (!text) return;
    addChat(state.name, text);
    if (state.connected && state.ws && state.ws.readyState === WebSocket.OPEN) {
      try { state.ws.send(JSON.stringify({ t: 'chat', id: state.selfId, msg: text })); } catch {}
    }
  }

  function setGame(game) {
    state.game = game;
    state.spawnPos = (GAME_SPAWNS[game] || GAME_SPAWNS.obby).slice();
  }
  function onPlayerChange(cb) { state.listeners.add(cb); return () => state.listeners.delete(cb); }

  function startWithProfile() {
    const saved = localStorage.getItem('bloxoffProfileName');
    connect({ name: saved || 'Guest', game: state.game }).catch(() => {});
  }

  // ---------- Wire chat form / name modal ----------
  function wireUI() {
    const form = chatFormEl();
    const input = chatInputEl();
    const toggle = chatToggleEl();
    if (form && input) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = input.value.trim();
        if (!v) return;
        sendChat(v);
        input.value = '';
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') input.blur();
        e.stopPropagation(); // don't let the camera WASD hear keystrokes
      });
    }
    if (toggle) {
      toggle.addEventListener('click', () => {
        const log = chatLogEl();
        if (log) log.classList.toggle('visible');
      });
    }

    // Pressing Enter globally focuses chat input (when not in another input)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && document.activeElement !== input) {
        if (input && !nameModalEl() || (nameModalEl() && nameModalEl().style.display === 'none')) {
          input.focus();
        }
      }
    });

    const openSignup = () => {
      const modal = nameModalEl();
      if (!modal) return;
      const saved = localStorage.getItem('bloxoffProfileName');
      const input = nameInputEl();
      if (input && saved) input.value = saved;
      modal.style.display = 'flex'; modal.setAttribute('aria-hidden', 'false');
      if (input) input.focus();
    };

    const playNow = playNowBtnEl();
    if (playNow) playNow.addEventListener('click', () => {
      const saved = localStorage.getItem('bloxoffProfileName');
      connect({ name: saved || 'Guest', game: state.game }).catch(() => {});
    });
    const browse = browseGamesBtnEl();
    if (browse) browse.addEventListener('click', () => {
      const menu = document.getElementById('gameMenu');
      if (menu) { menu.style.display = 'flex'; menu.setAttribute('aria-hidden', 'false'); }
    });
    const closeSignup = closeSignupEl();
    if (closeSignup) closeSignup.addEventListener('click', () => {
      const modal = nameModalEl(); if (modal) { modal.style.display = 'none'; modal.setAttribute('aria-hidden', 'true'); }
    });

    const submit = nameSubmitEl();
    const nm = nameInputEl();
    if (submit && nm) {
      const handler = async () => {
        const v = nm.value.trim();
        const name = v || ('Guest' + Math.floor(Math.random() * 999));
        localStorage.setItem('bloxoffProfileName', name);
        // Lock the UI: show hint until connect resolves
        submit.disabled = true;
        connect({ name, game: 'obby' }).catch(() => {});
        submit.disabled = false;
      };
      submit.addEventListener('click', (e) => { e.preventDefault(); handler(); });
      nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handler(); } });
    }
  }

  window.Multiplayer = {
    connect,
    sendState,
    sendChat,
    addChat,
    setGame,
    onPlayerChange,
    tickPlayers,
    start: () => {
      const saved = localStorage.getItem('bloxoffProfileName');
      connect({ name: saved || 'Guest', game: state.game }).catch(() => {});
    },
    get selfId() { return state.selfId; },
    get connected() { return state.connected; },
    get name() { return state.name; },
    get players() { return state.remote; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireUI);
  } else {
    wireUI();
  }
})();
