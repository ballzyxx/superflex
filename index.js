'use strict';
// SuperFlex (Bloodmoon TERA, made 2026-12-17, CHANGES §205)
//
// The server decides what hits you from where it thinks you are. While SuperFlex is on, every message that
// tells the server where you stand goes out <height> units higher (default 350), so attacks pass under you.
//
// It works on the connection itself, not with hooks:
//  - Outgoing: the height is added in connection.sendServer, after every mod's hooks have run. The game and all
//    other mods (Ping-Remover, Memeslash, Speedster, Teleport, ...) keep seeing your real height, and positions
//    that other mods send are raised too.
//  - Incoming: before any hook runs, the height is taken back off where the server repeats your raised position
//    (skill steps, dashes, revive, ...), so your own screen never floats. A server move to a new spot (a pull,
//    a teleport, a new zone) is left alone: only a position about <height> above your last real one, close by,
//    is lowered.
// Where you aim a ground skill (dest, arrow endpoints) is never raised, so your area attacks still land.
//
// 1.1.0 (§206): a window like Speedster's (/8 flex ui, window key Ctrl+Shift+I by default) and a game hotkey through
// AutoHotkey v2 (toggle, or hold = on only while held), which works only while this TERA window is in front.
//
// 1.2.0 (§210): a buff icon only you see (like Speedster's) while SuperFlex is on, or while you hold the hotkey.
// Default "Feather Fall" (99070034): a feather icon nothing on this server gives you. It is a picture in your own
// buff bar only; the server is never told about it.
//
// 1.3.0 (§211): instant height. Turning it on or off (key press, key release, command, window) tells the server at
// once, in whatever state you are, with the message your own game would send in that state: standing or running
// (C_PLAYER_LOCATION), in a skill (C_NOTIFY_LOCATION_IN_ACTION / _IN_DASH, at the spot the skill has carried you to),
// knocked down / staggered (C_UPDATE_REACTION_POS). While it is on and the server moves you itself (pull, knockback,
// stun, teleport, revive, new zone), your raised spot is sent again straight away. Waits only while a skill you asked
// for has not started yet and while you are in the air; nothing while dead, flying a mount or climbing.
// Knockdown positions inside hit messages (S_EACH_SKILL_RESULT) are lowered for your game too. /8 flex instant = off.
//
// 1.4.0 (§212): standing while running. The server keeps a raised height only for a standing spot: for a run or walk
// message it works out where you are by walking its own ground map from where you started (Creature::GetRealPos), so
// outdoors you were back on the ground for hits while running. Now, while SuperFlex is on, every run / walk message
// is followed straight away by a stop message at the same raised spot: the run still goes first (so it cancels a skill
// as before), then the stop puts you back to standing, raised. /8 flex stand = off. Not while swimming or on a shuttle.

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

let electron = null;
try { electron = require('electron'); } catch (e) { /* the command-line Toolbox has no windows */ }

// Client -> server: the vec3 fields that are raised. The first one is where you stand.
const OUT = {
	C_PLAYER_LOCATION: ['loc', 'dest'],
	C_PLAYER_FLYING_LOCATION: ['loc', 'dest'],
	C_END_CLIMBING: ['loc'],
	C_START_SKILL: ['loc'],
	C_START_TARGETED_SKILL: ['loc'],
	C_START_COMBO_INSTANT_SKILL: ['loc'],
	C_START_INSTANCE_SKILL: ['loc'],
	C_START_INSTANCE_SKILL_EX: ['loc'],
	C_PRESS_SKILL: ['loc'],
	C_NOTIFY_LOCATION_IN_ACTION: ['loc'],
	C_NOTIFY_LOCATION_IN_DASH: ['loc'],
	C_USE_ITEM: ['loc'],
	C_UPDATE_REACTION_POS: ['loc'],
};
const SKILL_OUT = new Set(['C_START_SKILL', 'C_START_TARGETED_SKILL', 'C_START_COMBO_INSTANT_SKILL', 'C_START_INSTANCE_SKILL',
	'C_START_INSTANCE_SKILL_EX', 'C_PRESS_SKILL', 'C_NOTIFY_LOCATION_IN_ACTION', 'C_NOTIFY_LOCATION_IN_DASH']);
// asking the server to start a skill (it answers with S_ACTION_STAGE)
const START_OUT = new Set(['C_START_SKILL', 'C_START_TARGETED_SKILL', 'C_START_COMBO_INSTANT_SKILL', 'C_START_INSTANCE_SKILL',
	'C_START_INSTANCE_SKILL_EX', 'C_PRESS_SKILL']);

// Server -> client: [field that must be you (null = always you), vec3 fields that may echo your raised height]
const IN = {
	S_ACTION_STAGE: ['gameId', ['loc']],
	S_ACTION_END: ['gameId', ['loc']],
	S_AIR_REACTION_END: ['gameId', ['loc']],
	S_CREATURE_LIFE: ['gameId', ['loc']],
	S_DEAD_LOCATION: ['gameId', ['loc']],
	S_FEARMOVE_STAGE: ['gameId', ['loc', 'dest']],
	S_FEARMOVE_END: ['gameId', ['loc']],
	S_INSTANT_DASH: ['gameId', ['loc']],
	S_INSTANT_MOVE: ['gameId', ['loc']],
	S_POSITION_SWAP: ['gameId', ['loc']],
	S_SPAWN_ME: ['gameId', ['loc']],
	S_START_CLIMBING: ['gameId', ['loc', 'dest']],
	S_START_USER_PROJECTILE: ['gameId', ['loc']],
	S_USER_LOCATION_IN_ACTION: ['gameId', ['loc']],
	S_INSTANT_PULL: ['target', ['loc']],
	S_PUSHED_BY_SHIELD: ['target', ['loc']],
	S_LOAD_TOPO: [null, ['loc']],
};

const MIN_HEIGHT = 1;
const MAX_HEIGHT = 2000;
const NEAR_XY = 2500;        // an echo of your raised position is never further than this from your last real one
const STOP_TYPE = 7;         // C_PLAYER_LOCATION type sent when you stand still
const SKILL_QUIET_MS = 1000; // no position refresh this soon after a skill message (a stop could end the skill)
const HEIGHT_PRESETS = [150, 250, 350, 500, 1000];
const UI_W = 460;
const UI_H = 880;
const UI_MIN_W = 380;
const UI_MIN_H = 480;
const INDICATOR_DEFAULT = 99070034; // Feather Fall
const INDICATOR_MAX_ID = 0x7fffffff;
const INDICATOR_DELAY_MS = 800;     // the game takes a fake buff only a moment after you appear
// 1.3.0 instant height
const INSTANT_GAP_MS = 100;         // re-sends after server moves: at most one this often
const REASSERT_LIMIT = 8;           // at most this many re-sends after server moves in REASSERT_WINDOW_MS, then a pause
const REASSERT_WINDOW_MS = 2000;
const REASSERT_PAUSE_MS = 3000;
const REASSERT_DELAY_MS = 30;       // after a server move: a moment for the game to take it first
const SPAWN_DELAY_MS = 600;         // after a loading screen / revive spot
const PENDING_SKILL_MS = 600;       // a skill was asked for and the server has not started it yet: wait (a stop could cancel it)
const AIRBORNE_WAIT_MS = 2500;      // jumping / falling: wait for the landing
const RETRY_MS = 50;
const MOVE_FRESH_MS = 5000;         // a run / walk / swim message this recent: you are still moving (sent about every 0.1 s)
const FLYING_FRESH_MS = 3000;
const ACTION_MAX_MS = 60000;        // a skill with no end message after this long is forgotten
const REACTION_MIN_MS = 500;
const REACTION_MAX_MS = 6000;
const MAX_TRAVEL = 1500;            // a skill or knockback never carries you further than this (guard for odd data)
const AIR_TYPES = new Set([2, 5, 6, 10]);  // C_PLAYER_LOCATION types while jumping / falling
const KEEP_TYPES = new Set([0, 1, 8, 9]);  // running, walking, swimming: re-send with the same type
const RUN_TYPES = new Set([0, 1]);         // running, walking: followed by a stop while SuperFlex is on (1.4.0)
const PROBE_A = 0x1122334455667788n, PROBE_B = 0x0f1e2d3c4b5a6978n;
const AHK_DEFAULTS = ['%ProgramFiles%\\AutoHotkey\\v2\\AutoHotkey64.exe', '%ProgramFiles%\\AutoHotkey\\v2\\AutoHotkey.exe',
	'%ProgramFiles%\\AutoHotkey\\AutoHotkey64.exe', '%ProgramFiles%\\AutoHotkey\\AutoHotkey.exe'];

// A game hotkey is written into an AutoHotkey script, so only key-name characters are allowed (no quotes, braces,
// line breaks). '' = off, null = not allowed.
const KEY_ALIASES = { minus: '-', mouse4: 'XButton1', m4: 'XButton1', mouse5: 'XButton2', m5: 'XButton2' };
function cleanKey(raw) {
	const k = String(raw == null ? '' : raw).trim();
	if (!k || /^(off|none)$/i.test(k)) return '';
	const v = KEY_ALIASES[k.toLowerCase()] || k;
	return /^[A-Za-z0-9_+^!#*~$<>& -]{1,40}$/.test(v) && !v.includes('::') ? v : null;
}
// GetKeyState takes a plain key name: drop modifier symbols and ' up', use the last key of 'a & b'
function stateKey(k) {
	let s = String(k).trim();
	const amp = s.lastIndexOf('&');
	if (amp > 0 && amp < s.length - 1) s = s.slice(amp + 1).trim();
	s = s.replace(/\s+up$/i, '');
	while (s.length > 1 && '#!^+<>*~$'.includes(s[0])) s = s.slice(1);
	return s;
}
let instanceCount = 0;

// keyboard minus and numpad minus are different keys; either one binds both
const keysOf = k => (k === '-' || k === 'NumpadSub' ? ['-', 'NumpadSub'] : [k]);
// Electron accelerator for the window key: '' = off, null = not allowed
function cleanAccel(raw) {
	const a = String(raw == null ? '' : raw).replace(/\s+/g, '');
	if (!a || /^(off|none)$/i.test(a)) return '';
	return /^[A-Za-z0-9+]{1,40}$/.test(a) && !/^\+|\+$|\+\+/.test(a) ? a : null;
}

const isVec = v => !!v && typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number'
	&& Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && !(v.x === 0 && v.y === 0 && v.z === 0);
const copyVec = v => ({ x: v.x, y: v.y, z: v.z });

module.exports = function SuperFlex(mod) {
	const d = mod.dispatch;
	const conn = mod.connection;

	const height = () => {
		const h = Math.round(Number(mod.settings.height));
		return Number.isFinite(h) ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, h)) : 350;
	};

	// What the server was last told: your real spot and how much it was raised by.
	let sent = null;        // { x, y, z, offset }
	let lastLoc = null;     // last C_PLAYER_LOCATION (real values), for the position refresh
	let standAfter = null;  // 1.4.0: the stop message to send right after the run message being sent now
	let standCount = 0;     // stops sent after run messages since the mod loaded (status)
	let lastOutName = null; // name of the last position message sent
	let lastSkillAt = 0;
	let errorShown = false;
	let active = true;
	let indicatorShown = 0;     // buff id the game shows now (0 = none)
	let indicatorReady = false; // you have appeared in the world and the game takes fake buffs
	let indicatorTimer = null;
	// 1.3.0 instant height: what you are doing, as the server sees it (real heights)
	let action = null;          // your skill the server runs: { id, skill, stage, loc, w, at, speed, anim, dash, fix }
	let reaction = null;        // knockdown / stagger: { id, skill, stage, loc, w, at, speed, anim, until, fix }
	let spot = null;            // best-known real spot: { loc, w, at }
	let clock = null;           // the game's clock: { time, at }
	let pendingSkillAt = 0;     // a skill was asked for, no S_ACTION_STAGE yet
	let airborneAt = 0;
	let flyingAt = 0;
	let climbing = false;
	let fearUntil = 0;
	let instantTimer = null;
	let instantTries = 0;
	let lastPushAt = 0;
	let reassertStart = 0, reassertCount = 0, reassertPauseUntil = 0;

	const msg = text => { try { mod.command.message(text); } catch (e) { /* not in game */ } };

	function reportError(where, e) {
		mod.error(`SuperFlex: ${where} failed, the message was passed on unchanged`);
		mod.error(e);
		if (!errorShown) {
			errorShown = true;
			msg(`SuperFlex hit an error (${where}); that message went through unchanged. Details are in the Toolbox log.`);
		}
	}

	// Where the "who" field (an 8-byte game id) sits in a message, found by writing two test messages; null = not fixed
	// (then the whole message is read). Lets SuperFlex skip other people's and monsters' messages without reading them.
	function whoOffset(id, who) {
		try {
			const find = (b, v) => { for (let i = 4; i + 8 <= b.length; i++) if (b.readBigUInt64LE(i) === v) return i; return -1; };
			const a = find(d.protocol.write(id, { [who]: PROBE_A }), PROBE_A);
			const b = find(d.protocol.write(id, { [who]: PROBE_B, reaction: { animSeq: [{ duration: 1, distance: 1 }, { duration: 2, distance: 2 }] } }), PROBE_B);
			return a >= 4 && a === b ? a : null;
		} catch (e) {
			return null;
		}
	}
	// opcode -> { name, id, who, whoAt, fields } for the messages this patch has (who: field that must be you, or null)
	function table(src, withWho) {
		const map = new Map();
		for (const [name, spec] of Object.entries(src)) {
			const code = d.protocolMap.name.get(name);
			if (code === undefined) continue;
			let id;
			try { id = d.resolve(name, '*'); } catch (e) { continue; }
			if (!id || !id.definition || !id.definition.readable || !id.definition.writeable) continue;
			map.set(code, withWho ? { name, id, who: spec[0], whoAt: spec[0] ? whoOffset(id, spec[0]) : null, fields: spec[1] } : { name, id, who: null, fields: spec });
		}
		return map;
	}
	const outCodes = table(OUT, false);
	const inCodes = table(IN, true);
	// hits: knockdowns and staggers start here (reaction); thousands a second in big fights, so only yours are read
	const hitInfo = table({ S_EACH_SKILL_RESULT: ['target', []] }, true);
	const hitCode = d.protocolMap.name.get('S_EACH_SKILL_RESULT');
	const hit = hitInfo.get(hitCode) || null;
	const isMe = (data, at) => {
		if (at === null || at === undefined) return true; // not known where: read it
		let me;
		try { me = mod.game.me.gameId; } catch (e) { return true; }
		if (!me) return true;
		return data.length >= at + 8 && data.readBigUInt64LE(at) === BigInt(me);
	};

	// ---- outgoing: raise ----
	function raise(data) {
		if (!Buffer.isBuffer(data) || data.length < 4) return data;
		const info = outCodes.get(data.readUInt16LE(2));
		if (!info) return data;

		const ev = d.protocol.parse(info.id, data);
		const here = ev[info.fields[0]];
		if (!isVec(here)) return data;

		const offset = mod.settings.enabled ? height() : 0;
		const newState = !sent || sent.offset !== offset;
		sent = { x: here.x, y: here.y, z: here.z, offset };
		if (newState && win) pushState(); // the window shows what the server has you at
		lastOutName = info.name;
		if (SKILL_OUT.has(info.name)) lastSkillAt = Date.now();
		if (info.name === 'C_PLAYER_LOCATION') {
			lastLoc = {
				loc: { x: here.x, y: here.y, z: here.z }, w: ev.w, lookDirection: ev.lookDirection, type: ev.type,
				jumpDistance: ev.jumpDistance, inShuttle: ev.inShuttle, time: ev.time, at: Date.now(),
				dest: isVec(ev.dest) ? { x: ev.dest.x, y: ev.dest.y, z: ev.dest.z } : { x: here.x, y: here.y, z: here.z },
			};
		}
		try { trackOut(info.name, ev, here); } catch (e) { reportError('following your position', e); }
		if (!offset) return data;

		for (const f of info.fields) if (isVec(ev[f])) ev[f].z += offset;
		const out = d.protocol.write(info.id, ev);
		// 1.4.0: a run / walk makes the server walk you along its ground map; a stop right after keeps you standing, raised
		if (info.name === 'C_PLAYER_LOCATION' && standOn() && RUN_TYPES.has(Number(ev.type)) && !ev.inShuttle) {
			standAfter = d.protocol.write(info.id, Object.assign({}, ev, { type: STOP_TYPE, dest: copyVec(ev.loc), jumpDistance: 0 }));
		}
		return out;
	}

	// ---- incoming: take the height back off where the server repeats it ----
	function lower(v) {
		if (!isVec(v) || !sent || !sent.offset) return false;
		if (Math.hypot(v.x - sent.x, v.y - sent.y) > NEAR_XY) return false;
		if (Math.abs(v.z - (sent.z + sent.offset)) > sent.offset / 2) return false;
		v.z -= sent.offset;
		return true;
	}

	// Also follows what you are doing (skill, knockdown, server moves) for the instant height, also while SuperFlex is off.
	function unraise(data) {
		if (!Buffer.isBuffer(data) || data.length < 4) return data;
		const code = data.readUInt16LE(2);
		if (hit && code === hitCode) return onHit(data);
		const info = inCodes.get(code);
		if (!info) return data;
		if (info.who && !isMe(data, info.whoAt)) return data; // someone else: not read at all

		const ev = d.protocol.parse(info.id, data);
		if (info.who && !mod.game.me.is(ev[info.who])) return data;
		if (info.name === 'S_LOAD_TOPO') {
			action = null;
			reaction = null;
			pendingSkillAt = 0;
			airborneAt = 0;
			climbing = false;
			fearUntil = 0;
			if (ev.zone !== mod.game.me.zone) { // a new zone: nothing there is an echo
				sent = null;
				if (win) pushState();
				return data;
			}
		}
		let changed = false;
		if (sent && sent.offset) for (const f of info.fields) if (lower(ev[f])) changed = true;
		try { trackIn(info.name, ev, changed); } catch (e) { reportError('following your position', e); }
		return changed ? d.protocol.write(info.id, ev) : data;
	}

	// a hit on you: a knockdown / stagger moves you (reaction). Its position is lowered for your game like the others.
	function onHit(data) {
		if (!isMe(data, hit.whoAt)) return data;
		const ev = d.protocol.parse(hit.id, data);
		if (!mod.game.me.is(ev.target)) return data;
		const r = ev.reaction;
		if (!r || !r.enable) return data;
		let changed = false;
		if (sent && sent.offset && lower(r.loc)) changed = true;
		try {
			const now = Date.now();
			const loc = isVec(r.loc) ? copyVec(r.loc) : (spot ? copyVec(spot.loc) : null);
			if (loc) {
				const total = (r.animSeq || []).reduce((s, a) => s + Math.max(0, Number(a.duration) || 0), 0);
				action = null; // a knockdown ends your skill
				reaction = { id: r.id, skill: r.skill, stage: r.stage, loc, w: Number(r.w) || 0, at: now, speed: 1, anim: r.animSeq || [],
					until: now + Math.min(REACTION_MAX_MS, Math.max(REACTION_MIN_MS, total + 300)), fix: null };
				setSpot(loc, r.w);
				if (!changed) serverMoved(REASSERT_DELAY_MS);
			}
		} catch (e) { reportError('following a knockdown', e); }
		return changed ? d.protocol.write(hit.id, ev) : data;
	}

	// ---- install on the connection ----
	const origSend = conn.sendServer;
	const ownSend = Object.prototype.hasOwnProperty.call(conn, 'sendServer');
	function sendServer(data) {
		standAfter = null;
		if (active) {
			try { data = raise(data); } catch (e) { reportError('raising a position', e); }
		}
		const res = origSend.call(conn, data);
		if (standAfter) { // right behind the run message, so nothing comes between them
			const stop = standAfter;
			standAfter = null;
			try { origSend.call(conn, stop); standCount++; } catch (e) { reportError('sending your standing spot', e); }
		}
		return res;
	}
	conn.sendServer = sendServer;

	const origHandle = d.handle;
	const ownHandle = Object.prototype.hasOwnProperty.call(d, 'handle');
	function handle(data, incoming, fake) {
		if (active && incoming && !fake) {
			try { data = unraise(data); } catch (e) { reportError('lowering a server position', e); }
		}
		return origHandle.call(d, data, incoming, fake);
	}
	d.handle = handle;

	// ---- refresh: tell the server right away when you stand still and switch on/off or change the height ----
	// (with instant height off, as in 1.2.0)
	function refreshStill() {
		if (!mod.game.isIngame || !mod.game.me.alive || !lastLoc) return false;
		if (lastOutName !== 'C_PLAYER_LOCATION' || Number(lastLoc.type) !== STOP_TYPE) return false;
		if (Date.now() - lastSkillAt < SKILL_QUIET_MS) return false;
		const now = Date.now();
		return mod.send('C_PLAYER_LOCATION', '*', {
			loc: lastLoc.loc, w: lastLoc.w, lookDirection: lastLoc.lookDirection, dest: lastLoc.loc, type: STOP_TYPE,
			jumpDistance: 0, inShuttle: lastLoc.inShuttle, time: (Number(lastLoc.time) + (now - lastLoc.at)) >>> 0,
		});
	}
	// true = the server was told now (or will be in a moment by itself)
	function refresh() {
		return instantOn() ? pushNow(true) : refreshStill();
	}

	// ---- instant height (1.3.0): tell the server at once, in whatever state you are ----
	const instantOn = () => mod.settings.instant !== false;
	const standOn = () => mod.settings.stand !== false;
	function setSpot(loc, w, fromMove = false) {
		if (!isVec(loc)) return;
		const ww = Number(w);
		spot = { loc: copyVec(loc), w: Number.isFinite(ww) ? ww : (spot ? spot.w : 0), at: Date.now(), fromMove };
	}
	// the game's own clock (C_PLAYER_LOCATION time), carried on from its last message
	function gameTime(now) {
		if (clock) return (clock.time + (now - clock.at)) >>> 0;
		return Math.floor(os.uptime() * 1000) >>> 0;
	}
	// how far a skill or knockdown has carried you after ms (its movement steps, at its speed)
	function travelled(anim, ms, speed) {
		let t = Math.max(0, ms) * (speed > 0 ? speed : 1);
		let sum = 0;
		for (const a of anim || []) {
			if (t <= 0) break;
			const dur = Math.max(0, Number(a.duration) || 0);
			const dist = Number(a.distance) || 0;
			if (dur <= 0 || t >= dur) { sum += dist; t -= dur; } else { sum += dist * t / dur; t = 0; }
		}
		return Math.max(-MAX_TRAVEL, Math.min(MAX_TRAVEL, sum));
	}
	// where a skill / knockdown has you now: its start (or the last spot your game reported in it) plus the movement since
	function whereNow(a, now) {
		const base = a.fix || { loc: a.loc, el: 0 };
		const dist = travelled(a.anim, now - a.at, a.speed) - travelled(a.anim, base.el, a.speed);
		return { x: base.loc.x + Math.cos(a.w) * dist, y: base.loc.y + Math.sin(a.w) * dist, z: base.loc.z };
	}
	function sendPos(name, obj) {
		try {
			return mod.send(name, '*', obj) !== false;
		} catch (e) {
			reportError('sending your height', e);
			return false;
		}
	}
	function retry() {
		if (instantTries++ >= 60) return false; // ~3 s: give up, the next move carries it
		if (!instantTimer) instantTimer = mod.setTimeout(() => { instantTimer = null; pushNow(false); }, RETRY_MS);
		return true;
	}
	// Sends your spot with the message your game would send in this state; sendServer adds the height (or not, when off).
	function pushNow(fresh) {
		if (instantTimer) {
			try { mod.clearTimeout(instantTimer); } catch (e) { /* gone */ }
			instantTimer = null;
		}
		if (fresh) instantTries = 0;
		if (!active || !mod.game.isIngame || !mod.game.me.alive) return false;
		const now = Date.now();
		if (climbing || now - flyingAt < FLYING_FRESH_MS || now < fearUntil) return false; // the next move carries it
		if (action && now - action.at > ACTION_MAX_MS) action = null;
		if (reaction && now > reaction.until) reaction = null;
		if (reaction) {
			lastPushAt = now;
			return sendPos('C_UPDATE_REACTION_POS', { skill: reaction.skill, loc: whereNow(reaction, now) });
		}
		if (action) {
			lastPushAt = now;
			return sendPos(action.dash ? 'C_NOTIFY_LOCATION_IN_DASH' : 'C_NOTIFY_LOCATION_IN_ACTION',
				{ skill: action.skill, stage: action.stage, loc: whereNow(action, now), w: action.w });
		}
		// a skill on its way (a stop now could cancel it) or in the air (a stop would end the jump): in a moment
		if (now - pendingSkillAt < PENDING_SKILL_MS || (airborneAt && now - airborneAt < AIRBORNE_WAIT_MS)) return retry();
		const l = lastLoc;
		const fromMove = !!(spot && spot.fromMove && l);
		lastPushAt = now;
		if (fromMove && now - l.at < MOVE_FRESH_MS && KEEP_TYPES.has(Number(l.type))) {
			// running / walking / swimming: the same message again from your last spot; your next one follows as usual
			return sendPos('C_PLAYER_LOCATION', { loc: l.loc, w: l.w, lookDirection: l.lookDirection, dest: l.dest,
				type: Number(l.type), jumpDistance: 0, inShuttle: !!l.inShuttle, time: gameTime(now) });
		}
		const at = spot || (l ? { loc: l.loc, w: l.w } : null);
		if (!at) return false;
		return sendPos('C_PLAYER_LOCATION', { loc: at.loc, w: at.w, lookDirection: fromMove ? l.lookDirection : at.w, dest: at.loc,
			type: STOP_TYPE, jumpDistance: 0, inShuttle: !!(l && l.inShuttle), time: gameTime(now) });
	}
	function schedulePush(delay) {
		if (instantTimer) return; // one is already coming
		instantTries = 0;
		const wait = Math.max(0, delay || 0, lastPushAt + INSTANT_GAP_MS - Date.now());
		instantTimer = mod.setTimeout(() => { instantTimer = null; pushNow(false); }, wait);
	}
	// the server put you somewhere itself (at your real height): while on, send your raised spot again
	function serverMoved(delay) {
		if (!active || !mod.settings.enabled || !instantOn()) return;
		const now = Date.now();
		if (now < reassertPauseUntil) return;
		if (now - reassertStart > REASSERT_WINDOW_MS) { reassertStart = now; reassertCount = 0; }
		if (++reassertCount > REASSERT_LIMIT) { reassertPauseUntil = now + REASSERT_PAUSE_MS; return; } // never a storm
		schedulePush(delay);
	}
	function resetInstant() {
		action = null;
		reaction = null;
		spot = null;
		pendingSkillAt = 0;
		airborneAt = 0;
		flyingAt = 0;
		climbing = false;
		fearUntil = 0;
		if (instantTimer) {
			try { mod.clearTimeout(instantTimer); } catch (e) { /* gone */ }
			instantTimer = null;
		}
	}
	// what your game told the server (real values, before the height is added)
	function trackOut(name, ev, here) {
		const now = Date.now();
		setSpot(here, typeof ev.w === 'number' ? ev.w : undefined, name === 'C_PLAYER_LOCATION');
		if (name === 'C_PLAYER_LOCATION') {
			if (Number.isFinite(Number(ev.time))) clock = { time: Number(ev.time) >>> 0, at: now };
			reaction = null; // moving by yourself again
			climbing = false;
			airborneAt = AIR_TYPES.has(Number(ev.type)) ? now : 0;
		} else if (name === 'C_PLAYER_FLYING_LOCATION') {
			flyingAt = now;
		} else if (name === 'C_END_CLIMBING') {
			climbing = false;
		} else if (START_OUT.has(name)) {
			pendingSkillAt = now;
			airborneAt = 0;
		} else if (name === 'C_NOTIFY_LOCATION_IN_ACTION' || name === 'C_NOTIFY_LOCATION_IN_DASH') {
			if (action) {
				action.fix = { loc: copyVec(here), el: now - action.at };
				if (name === 'C_NOTIFY_LOCATION_IN_DASH') action.dash = true;
			}
		} else if (name === 'C_UPDATE_REACTION_POS') {
			if (reaction) reaction.fix = { loc: copyVec(here), el: now - reaction.at };
		}
	}
	// what the server told your game about you (already lowered); lowered = it was an echo of your raised spot
	function trackIn(name, ev, lowered) {
		const now = Date.now();
		const fix = loc => {
			if (!isVec(loc)) return;
			if (action) action.fix = { loc: copyVec(loc), el: now - action.at };
			if (reaction) reaction.fix = { loc: copyVec(loc), el: now - reaction.at };
		};
		switch (name) {
			case 'S_ACTION_STAGE':
				if (!isVec(ev.loc)) return;
				pendingSkillAt = 0;
				reaction = null;
				action = { id: ev.id, skill: ev.skill, stage: ev.stage, loc: copyVec(ev.loc), w: Number(ev.w) || 0, at: now,
					speed: Number(ev.speed) > 0 ? Number(ev.speed) : 1, anim: ev.animSeq || [],
					dash: !!(action && action.id === ev.id && action.dash), fix: null };
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(0); // the server runs this skill from your real height: up again inside it
				return;
			case 'S_ACTION_END':
				if (!action || action.id === ev.id) action = null;
				if (reaction && reaction.id === ev.id) reaction = null;
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(REASSERT_DELAY_MS);
				return;
			case 'S_INSTANT_DASH':
				if (action) action.dash = true;
				fix(ev.loc);
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(REASSERT_DELAY_MS);
				return;
			case 'S_INSTANT_PULL':
				if (ev.success === false) return;
				// falls through
			case 'S_INSTANT_MOVE':
			case 'S_PUSHED_BY_SHIELD':
			case 'S_POSITION_SWAP':
				fix(ev.loc);
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(REASSERT_DELAY_MS);
				return;
			case 'S_USER_LOCATION_IN_ACTION':
				fix(ev.loc);
				setSpot(ev.loc, ev.w);
				return;
			case 'S_AIR_REACTION_END':
				reaction = null;
				setSpot(ev.loc);
				if (!lowered) serverMoved(REASSERT_DELAY_MS);
				return;
			case 'S_FEARMOVE_STAGE': // feared: the server walks you around, nothing can be sent until it ends
				fearUntil = now + 10000;
				setSpot(ev.loc, ev.w);
				return;
			case 'S_FEARMOVE_END':
				fearUntil = 0;
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(REASSERT_DELAY_MS);
				return;
			case 'S_CREATURE_LIFE':
				action = null;
				reaction = null;
				if (!ev.alive) return;
				setSpot(ev.loc);
				if (!lowered) serverMoved(SPAWN_DELAY_MS); // revived
				return;
			case 'S_DEAD_LOCATION':
				action = null;
				reaction = null;
				setSpot(ev.loc);
				return;
			case 'S_SPAWN_ME':
				resetInstant();
				setSpot(ev.loc, ev.w);
				if (!lowered) serverMoved(SPAWN_DELAY_MS); // after a loading screen
				return;
			case 'S_START_CLIMBING':
				climbing = true;
				return;
			default:
				return;
		}
	}

	// Invincible Mode (HSDN) raises you too; with both on you would go up by both heights.
	function invincibleModeOn() {
		try {
			if (!mod.manager || typeof mod.manager.isLoaded !== 'function' || !mod.manager.isLoaded('invincible-mode')) return false;
			const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'invincible-mode', 'config.json'), 'utf8'));
			const s = j && j.data && typeof j.data === 'object' ? j.data : j;
			return !!(s && s.enabled);
		} catch (e) {
			return false;
		}
	}

	// ---- what to say about it (chat and window) ----
	const INV_WARNING = 'Invincible Mode is switched on too. If you also turn on its invincibility, you go up by both heights. /8 inv turns it off.';
	function whereText() {
		if (!sent) return 'the server has no position from you yet';
		if (sent.offset) return `the server has you ${sent.offset} up`;
		return 'the server has you at your real height';
	}
	function hotkeyLine() {
		const key = cleanKey(mod.settings.hotkey);
		const hk = key ? `Hotkey ${key} (${hotkeyMode()}): ${hotkeyStatus}.` : 'Hotkey: off (/8 flex hotkey F6 sets one).';
		const ui = cleanAccel(mod.settings.uiHotkey);
		return `${hk} Window: ${ui ? `${ui}, ${uiKeyStatus}` : 'no key, /8 flex ui'}.`;
	}

	function status() {
		msg(`SuperFlex is ${mod.settings.enabled ? 'on' : 'off'}, height ${height()}; ${whereText()}.`);
		msg(hotkeyLine());
		msg(indicatorLine());
		msg(instantLine());
		msg(standLine());
		if (mod.settings.enabled && invincibleModeOn()) msg(INV_WARNING);
	}

	// ---- buff icon (only you see it): shown while SuperFlex is on, like Speedster's indicator ----
	const indicatorId = () => {
		const n = Math.trunc(Number(mod.settings.indicatorAbnormalityId));
		return n >= 1 && n <= INDICATOR_MAX_ID ? n : 0;
	};
	const wantIndicator = () => !!(mod.settings.enabled && mod.settings.showIndicator !== false && indicatorId());
	// a packet to your own game only; the server never hears of it
	function sendIndicator(on, id) {
		try {
			const me = mod.game.me.gameId;
			if (!me) return false;
			if (on) return mod.send('S_ABNORMALITY_BEGIN', '*', { target: me, source: me, id, duration: BigInt(INDICATOR_MAX_ID), stacks: 1, hitCylinderId: 0, unk3: 0 }) !== false;
			return mod.send('S_ABNORMALITY_END', '*', { target: me, id }) !== false;
		} catch (e) {
			mod.error(`SuperFlex: the buff icon could not be ${on ? 'shown' : 'taken away'}`);
			mod.error(e);
			return false;
		}
	}
	// make the icon match: show it, take it away, or swap it when the buff id changed while it was shown
	function refreshIndicator() {
		if (!active || !indicatorReady || !mod.game.isIngame) return;
		const want = wantIndicator() ? indicatorId() : 0;
		if (want === indicatorShown) return;
		if (indicatorShown) {
			sendIndicator(false, indicatorShown);
			indicatorShown = 0;
		}
		if (want && sendIndicator(true, want)) indicatorShown = want;
	}
	function resetIndicator() {
		indicatorShown = 0; // the game drops fake buffs at every loading screen
		indicatorReady = false;
		if (indicatorTimer) {
			try { mod.clearTimeout(indicatorTimer); } catch (e) { /* gone */ }
			indicatorTimer = null;
		}
	}
	function instantLine() {
		return instantOn()
			? 'Instant height: on (the server is told at once, also in skills, knockdowns and after pulls; /8 flex instant turns it off).'
			: 'Instant height: off (the server is told at once only when you stand still; /8 flex instant turns it on).';
	}
	function standLine() {
		return standOn()
			? `Standing while running: on (while SuperFlex is on, each run step is followed by a standing message, so the server keeps you up while you run${standCount ? `; ${standCount} sent so far` : ''}; /8 flex stand turns it off).`
			: 'Standing while running: off (while you run, the server puts you on its ground map; /8 flex stand turns it on).';
	}
	function indicatorLine() {
		if (mod.settings.showIndicator === false) return 'Buff icon: off (/8 flex ind turns it on).';
		return `Buff icon: ${indicatorId() || INDICATOR_DEFAULT}${indicatorId() === INDICATOR_DEFAULT ? ' (Feather Fall)' : ''}, shown while SuperFlex is on${indicatorShown ? ' (showing now)' : ''}.`;
	}

	// how: 'command' / 'window' / 'hotkey' (saved, chat line) or 'hold' (hold-mode key: not saved, no chat line)
	function setEnabled(on, how = 'command') {
		const hold = how === 'hold';
		mod.settings.enabled = !!on;
		if (!hold) mod.saveSettings();
		const now = active && refresh();
		refreshIndicator();
		if (!hold) {
			msg(on
				? `SuperFlex on: the server sees you ${height()} higher${now ? '' : ' from your next move or skill'}.`
				: `SuperFlex off${now ? '' : ': back to your real height from your next move or skill'}.`);
		}
		pushState();
	}

	// final: a typed number or the end of a slider drag (saves, tells the server); otherwise only remembered
	function setHeight(value, final, how = 'command') {
		const n = Math.round(Number(value));
		if (value === undefined || value === null || value === '' || !Number.isFinite(n) || n < MIN_HEIGHT || n > MAX_HEIGHT) {
			if (how === 'command') msg(`Height must be a number from ${MIN_HEIGHT} to ${MAX_HEIGHT} (now ${height()}). Example: /8 flex h 350`);
			pushState();
			return;
		}
		mod.settings.height = n;
		if (final) {
			mod.saveSettings();
			const now = mod.settings.enabled && refresh();
			if (how === 'command') msg(`SuperFlex height set to ${height()}${mod.settings.enabled ? (now ? '.' : ', from your next move or skill.') : ' (SuperFlex is off).'}`);
		}
		pushState();
	}

	// ---- game hotkey through AutoHotkey v2, like Speedster: it only works while this TERA window is in front ----
	const instanceNo = ++instanceCount; // names the hotkey script when the game's process id is not known
	let ahkProc = null;
	let ahkTimer = null;
	let ahkGen = 0;
	let held = false;
	let lastKeyAt = 0;
	let hotkeyStatus = 'off';
	let hotkeyErrorShown = false;

	const hotkeyMode = () => (mod.settings.hotkeyMode === 'hold' ? 'hold' : 'toggle');
	function teraPid() {
		try {
			const ci = mod.clientInterface;
			const pid = Math.trunc(Number(ci && ci.info && ci.info.pid));
			return pid > 0 ? pid : 0;
		} catch (e) {
			return 0;
		}
	}
	function findAhk() {
		const list = [mod.settings.ahkPath, ...AHK_DEFAULTS];
		for (const p of list) {
			if (typeof p !== 'string' || !p.trim()) continue;
			const full = p.trim().replace(/%([^%]+)%/g, (m, n) => process.env[n] || '');
			try { if (fs.statSync(full).isFile()) return full; } catch (e) { /* next */ }
		}
		return null;
	}
	function bindingBlock(key) {
		return [
			`$~${key}::`,
			'{',
			'    stdout.Write("down`n")',
			'    stdout.Read(0)',
			`    while GetKeyState("${stateKey(key)}", "P")`,
			'        Sleep 1',
			'    stdout.Write("up`n")',
			'    stdout.Read(0)',
			'}',
			'',
		].join('\n');
	}

	// sendPackets false: only from the destructor (the connection may be going away)
	function stopHotkey(sendPackets = true) {
		ahkGen++;
		if (ahkTimer) {
			try { mod.clearTimeout(ahkTimer); } catch (e) { /* gone */ }
			ahkTimer = null;
		}
		if (held) {
			held = false;
			if (sendPackets) setEnabled(false, 'hold');
			else mod.settings.enabled = false;
		}
		const p = ahkProc;
		ahkProc = null;
		if (p) {
			try { p.kill(); } catch (e) { /* already gone */ }
			if (p.scriptPath) { try { fs.unlinkSync(p.scriptPath); } catch (e) { /* in use or gone */ } }
		}
	}

	function startHotkey() {
		stopHotkey(true);
		const key = cleanKey(mod.settings.hotkey);
		if (!key) {
			hotkeyStatus = key === null ? 'that key name is not allowed' : 'off';
			pushState();
			return;
		}
		const exe = findAhk();
		if (!exe) {
			hotkeyStatus = 'AutoHotkey v2 was not found (install it, or set its path in the window)';
			pushState();
			return;
		}
		hotkeyStatus = 'starting';
		const gen = ahkGen;
		// a moment for a watcher that was just stopped to let go of its script file
		ahkTimer = mod.setTimeout(() => {
			ahkTimer = null;
			if (gen === ahkGen && active) spawnHotkey(key, exe);
		}, 100);
		pushState();
	}

	function spawnHotkey(key, exe) {
		let script;
		try {
			script = fs.readFileSync(path.join(__dirname, 'ahk', 'hotkey.template.ahk'), 'utf8')
				.replace(/{{BINDINGS}}/g, keysOf(key).map(bindingBlock).join('\n'))
				.replace(/{{TOOLBOX_PID}}/g, String(process.pid))
				.replace(/{{WINDOW}}/g, teraPid() ? `ahk_pid ${teraPid()}` : 'ahk_exe TERA.exe');
		} catch (e) {
			hotkeyStatus = 'its script template is missing (ahk folder)';
			pushState();
			return;
		}
		const scriptPath = path.join(__dirname, 'ahk', `hotkey.runtime.${teraPid() || `x${instanceNo}`}.ahk`);
		try { fs.writeFileSync(scriptPath, script); } catch (e) {
			hotkeyStatus = `its script could not be written (${e.code || e.message})`;
			pushState();
			return;
		}
		let p;
		try {
			// /ErrorStdOut: a bad key name comes back as text (shown in chat and the window), not as an AutoHotkey error box
			p = spawn(exe, ['/ErrorStdOut', scriptPath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		} catch (e) {
			hotkeyStatus = `AutoHotkey did not start (${e.message})`;
			pushState();
			return;
		}
		p.scriptPath = scriptPath;
		ahkProc = p;
		hotkeyStatus = 'ready';

		let pending = '';
		try { p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); } catch (e) { /* plain buffers then */ }
		p.stdout.on('data', chunk => {
			if (ahkProc !== p) return;
			pending += String(chunk);
			const lines = pending.split(/\r?\n/);
			pending = lines.pop();
			for (const line of lines) {
				const l = line.trim().toLowerCase();
				if (l === 'down') keyDown();
				else if (l === 'up') keyUp();
			}
		});
		p.stderr.on('data', chunk => {
			if (ahkProc !== p) return;
			const text = String(chunk).trim().split(/\r?\n/)[0].slice(0, 200);
			if (!text) return;
			hotkeyStatus = `AutoHotkey says: ${text}`;
			if (!hotkeyErrorShown) { hotkeyErrorShown = true; msg(`SuperFlex hotkey ${key}: ${hotkeyStatus}`); }
			pushState();
		});
		const gone = why => {
			if (ahkProc !== p) return;
			ahkProc = null;
			try { fs.unlinkSync(scriptPath); } catch (e) { /* gone */ }
			if (hotkeyStatus === 'ready') hotkeyStatus = why;
			if (held) { held = false; setEnabled(false, 'hold'); }
			pushState();
		};
		p.on('exit', code => gone(`stopped (AutoHotkey exit ${code})`));
		p.on('error', e => gone(`AutoHotkey error: ${e.message}`));
		pushState();
	}

	function keyDown() {
		const now = Date.now();
		if (now - lastKeyAt < 80) return;
		lastKeyAt = now;
		if (hotkeyMode() === 'hold') {
			held = true;
			setEnabled(true, 'hold');
		} else {
			setEnabled(!mod.settings.enabled, 'hotkey');
		}
	}
	function keyUp() {
		if (!held) return;
		held = false;
		setEnabled(false, 'hold');
	}

	// ---- window key (Electron global shortcut, like Speedster's): opens / closes the window ----
	let uiKeyOwned = null;
	let uiKeyStatus = 'off';
	let uiKeyNoteShown = false;
	function unregisterUiKey() {
		if (!uiKeyOwned) return;
		try { electron.globalShortcut.unregister(uiKeyOwned); } catch (e) { /* gone */ }
		uiKeyOwned = null;
	}
	function registerUiKey() {
		unregisterUiKey();
		const accel = cleanAccel(mod.settings.uiHotkey);
		if (!accel) {
			uiKeyStatus = accel === null ? 'not a key combination Toolbox understands' : 'off';
			return;
		}
		if (!electron || !electron.globalShortcut) {
			uiKeyStatus = 'not available in this Toolbox';
			return;
		}
		const gs = electron.globalShortcut;
		try {
			// never take a key another mod or program already has
			if (gs.isRegistered(accel)) uiKeyStatus = 'already used by another mod';
			else if (gs.register(accel, toggleUi)) { uiKeyOwned = accel; uiKeyStatus = 'ready'; }
			else uiKeyStatus = 'taken by another program';
		} catch (e) {
			uiKeyStatus = 'not a key combination Toolbox understands';
		}
	}

	// ---- the window ----
	let win = null;
	function onScreen(x, y, w, h) {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
		try {
			return electron.screen.getAllDisplays().some(dsp => {
				const a = dsp.workArea;
				return x < a.x + a.width - 80 && y < a.y + a.height - 80 && x + w > a.x + 80 && y + h > a.y + 80;
			});
		} catch (e) {
			return false;
		}
	}
	function persistGeometry(w) {
		if (!w || w.isDestroyed()) return;
		try {
			const b = w.getBounds();
			if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
			mod.settings.uiX = b.x;
			mod.settings.uiY = b.y;
			if (b.width >= UI_MIN_W && b.height >= UI_MIN_H) { mod.settings.uiWidth = b.width; mod.settings.uiHeight = b.height; }
			mod.saveSettings();
		} catch (e) { /* window going away */ }
	}
	function uiState() {
		return {
			enabled: !!mod.settings.enabled, height: height(), min: MIN_HEIGHT, max: MAX_HEIGHT, presets: HEIGHT_PRESETS,
			where: whereText(), inGame: !!(mod.game && mod.game.isIngame),
			hotkey: String(mod.settings.hotkey || ''), hotkeyMode: hotkeyMode(), ahkPath: String(mod.settings.ahkPath || ''), hotkeyStatus,
			uiHotkey: String(mod.settings.uiHotkey || ''), uiKeyStatus, invincible: invincibleModeOn(),
			showIndicator: mod.settings.showIndicator !== false, indicatorAbnormalityId: indicatorId() || INDICATOR_DEFAULT,
			indicatorDefault: INDICATOR_DEFAULT, indicatorShown: !!indicatorShown, instant: instantOn(), stand: standOn(),
		};
	}
	function pushState() {
		if (!win || win.isDestroyed()) return;
		try { win.webContents.send('superflex-state', uiState()); } catch (e) { /* window going away */ }
	}
	function closeUi() {
		const w = win;
		win = null;
		if (!w || w.isDestroyed()) return;
		persistGeometry(w);
		try { w.close(); } catch (e) { /* gone */ }
	}
	function toggleUi() {
		if (win && !win.isDestroyed()) closeUi();
		else openUi();
	}
	function openUi() {
		if (!electron || !electron.BrowserWindow || !electron.ipcMain) {
			msg('The SuperFlex window needs the normal Toolbox (not the command-line one). The /8 flex commands still work.');
			return;
		}
		if (win && !win.isDestroyed()) { try { win.show(); win.focus(); } catch (e) { /* gone */ } return; }
		const s = mod.settings;
		const width = Math.max(UI_MIN_W, Math.round(Number(s.uiWidth)) || UI_W);
		const heightPx = Math.max(UI_MIN_H, Math.round(Number(s.uiHeight)) || UI_H);
		const opts = {
			width, height: heightPx, minWidth: UI_MIN_W, minHeight: UI_MIN_H, show: false, alwaysOnTop: true,
			title: 'SuperFlex', backgroundColor: '#10131a',
			webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
		};
		if (onScreen(Number(s.uiX), Number(s.uiY), width, heightPx)) { opts.x = Math.round(s.uiX); opts.y = Math.round(s.uiY); }
		const w = new electron.BrowserWindow(opts);
		win = w;
		const wcId = w.webContents.id;
		const mine = e => !!(e && e.sender && e.sender.id === wcId); // ipcMain is shared by every mod and connection
		const handlers = {
			'superflex-ready': e => { if (mine(e)) pushState(); },
			'superflex-toggle': (e, on) => { if (mine(e)) setEnabled(!!on, 'window'); },
			'superflex-height': (e, v, final) => { if (mine(e)) setHeight(v, !!final, 'window'); },
			'superflex-save': (e, patch) => { if (mine(e)) applyPatch(patch); },
			'superflex-reloadhk': e => { if (mine(e)) startHotkey(); },
			'superflex-close': e => { if (mine(e)) closeUi(); },
		};
		for (const [ch, fn] of Object.entries(handlers)) electron.ipcMain.on(ch, fn);
		let geoTimer = null;
		const saveGeo = () => {
			if (geoTimer) mod.clearTimeout(geoTimer);
			geoTimer = mod.setTimeout(() => { geoTimer = null; persistGeometry(w); }, 300);
		};
		try { w.removeMenu(); } catch (e) { /* older Electron */ }
		w.loadFile(path.join(__dirname, 'ui', 'index.html'));
		w.once('ready-to-show', () => { if (!w.isDestroyed()) w.show(); });
		w.on('move', saveGeo);
		w.on('resize', saveGeo);
		w.on('close', () => persistGeometry(w));
		w.on('closed', () => {
			if (geoTimer) { mod.clearTimeout(geoTimer); geoTimer = null; }
			for (const [ch, fn] of Object.entries(handlers)) electron.ipcMain.removeListener(ch, fn);
			if (win === w) win = null;
		});
	}

	// settings the window may change (enabled and height have their own messages)
	function applyPatch(patch) {
		if (!patch || typeof patch !== 'object') return;
		const s = mod.settings;
		const before = { hotkey: s.hotkey, hotkeyMode: hotkeyMode(), ahkPath: s.ahkPath, uiHotkey: s.uiHotkey };
		if (typeof patch.instant === 'boolean') s.instant = patch.instant;
		if (typeof patch.stand === 'boolean') s.stand = patch.stand;
		if (typeof patch.showIndicator === 'boolean') s.showIndicator = patch.showIndicator;
		if (patch.indicatorAbnormalityId !== undefined) {
			const raw = String(patch.indicatorAbnormalityId).trim();
			const n = Number(raw);
			if (/^\d{1,10}$/.test(raw) && n >= 1 && n <= INDICATOR_MAX_ID) s.indicatorAbnormalityId = n;
		}
		if (patch.hotkey !== undefined) {
			const k = cleanKey(patch.hotkey);
			if (k === null) hotkeyStatus = 'that key name is not allowed';
			else s.hotkey = k;
		}
		if (patch.hotkeyMode === 'toggle' || patch.hotkeyMode === 'hold') s.hotkeyMode = patch.hotkeyMode;
		if (typeof patch.ahkPath === 'string' && patch.ahkPath.length <= 260 && !/[\r\n"]/.test(patch.ahkPath)) s.ahkPath = patch.ahkPath.trim();
		if (patch.uiHotkey !== undefined) {
			const a = cleanAccel(patch.uiHotkey);
			if (a === null) uiKeyStatus = 'not a key combination Toolbox understands';
			else s.uiHotkey = a;
		}
		// hold mode: off until the key is held (saved off too)
		if (hotkeyMode() === 'hold' && before.hotkeyMode !== 'hold' && s.enabled) setEnabled(false, 'hold');
		mod.saveSettings();
		if (s.hotkey !== before.hotkey || hotkeyMode() !== before.hotkeyMode || s.ahkPath !== before.ahkPath) startHotkey();
		if (s.uiHotkey !== before.uiHotkey) registerUiKey();
		refreshIndicator();
		pushState();
	}

	// ---- chat commands ----
	const HELP = 'SuperFlex commands: /8 flex (on/off), /8 flex on, /8 flex off, /8 flex h [number] (height), /8 flex s (status), '
		+ '/8 flex ui (window), /8 flex hotkey [key or off], /8 flex hotkeymode toggle|hold, /8 flex uihotkey [keys or off], '
		+ '/8 flex ind (buff icon on/off), /8 flex ind [buff id], /8 flex instant (instant height on/off), /8 flex stand (standing while running on/off).';
	mod.command.add(['flex', 'superflex'], (...args) => {
		const a = String(args[0] || '').toLowerCase();
		const rest = args.slice(1).join(' ').trim();
		if (a === '') return setEnabled(!mod.settings.enabled);
		if (a === 'on') return setEnabled(true);
		if (a === 'off') return setEnabled(false);
		if (a === 's' || a === 'status') return status();
		if (a === 'h' || a === 'height') return setHeight(args[1], true, 'command');
		if (a === 'ui' || a === 'gui' || a === 'window') return openUi();
		if (a === 'hotkey' || a === 'key') {
			if (rest) {
				const k = cleanKey(rest);
				if (k === null) return msg(`"${rest.replace(/[<>&]/g, '')}" is not a key name SuperFlex can use. Examples: F6, XButton1 (mouse 4), XButton2 (mouse 5), -, Numpad0. Off: /8 flex hotkey off`);
				mod.settings.hotkey = k;
				mod.saveSettings();
				hotkeyErrorShown = false;
			}
			startHotkey();
			msg(cleanKey(mod.settings.hotkey) ? `SuperFlex hotkey: ${mod.settings.hotkey} (${hotkeyMode()}). It works while the TERA window is in front.` : 'SuperFlex hotkey off.');
			return;
		}
		if (a === 'hotkeymode' || a === 'mode') {
			const m = String(args[1] || '').toLowerCase();
			if (m !== 'toggle' && m !== 'hold') return msg(`Hotkey mode is ${hotkeyMode()}. Use /8 flex hotkeymode toggle (press = on/off) or hold (on while held).`);
			applyPatch({ hotkeyMode: m });
			msg(m === 'hold' ? 'SuperFlex hotkey mode: hold (on only while the key is held).' : 'SuperFlex hotkey mode: toggle (each press switches on/off).');
			return;
		}
		if (a === 'uihotkey' || a === 'uikey') {
			if (rest) {
				const acc = cleanAccel(rest);
				if (acc === null) return msg(`"${rest.replace(/[<>&]/g, '')}" is not a key combination. Example: /8 flex uihotkey Ctrl+Shift+I (off: /8 flex uihotkey off)`);
				mod.settings.uiHotkey = acc;
				mod.saveSettings();
				registerUiKey();
				pushState();
			}
			const acc = cleanAccel(mod.settings.uiHotkey);
			msg(acc ? `SuperFlex window key: ${acc} (${uiKeyStatus}).` : 'SuperFlex window key off; /8 flex ui opens the window.');
			return;
		}
		if (a === 'instant') {
			const m = String(args[1] || '').toLowerCase();
			applyPatch({ instant: m === 'on' ? true : m === 'off' ? false : !instantOn() });
			msg(instantLine());
			return;
		}
		if (a === 'stand') {
			const m = String(args[1] || '').toLowerCase();
			applyPatch({ stand: m === 'on' ? true : m === 'off' ? false : !standOn() });
			msg(standLine());
			return;
		}
		if (a === 'ind' || a === 'indicator' || a === 'icon') {
			if (rest) {
				const n = Number(rest);
				if (!/^\d{1,10}$/.test(rest) || n < 1 || n > INDICATOR_MAX_ID) {
					return msg(`"${rest.replace(/[<>&]/g, '')}" is not a buff id. Example: /8 flex ind ${INDICATOR_DEFAULT} (Feather Fall). On/off: /8 flex ind`);
				}
				applyPatch({ indicatorAbnormalityId: n, showIndicator: true });
			} else {
				applyPatch({ showIndicator: mod.settings.showIndicator === false });
			}
			msg(indicatorLine());
			return;
		}
		msg(HELP);
	});

	// the game drops fake buffs at every loading screen: show the icon again a moment after you appear
	mod.hook('S_SPAWN_ME', 'raw', () => {
		resetIndicator();
		indicatorTimer = mod.setTimeout(() => {
			indicatorTimer = null;
			indicatorReady = true;
			refreshIndicator();
			pushState();
		}, INDICATOR_DELAY_MS);
	});

	mod.game.on('enter_game', () => {
		sent = null;
		lastLoc = null;
		lastOutName = null;
		clock = null;
		resetIndicator();
		resetInstant();
		const key = cleanKey(mod.settings.hotkey);
		if (key && hotkeyMode() === 'hold') msg(`SuperFlex: hold ${key} to go ${height()} up.`);
		else if (mod.settings.enabled) msg(`SuperFlex on: the server sees you ${height()} higher. /8 flex turns it off.`);
		if (mod.settings.enabled && invincibleModeOn()) msg(INV_WARNING);
		const acc = cleanAccel(mod.settings.uiHotkey);
		if (acc && uiKeyStatus !== 'ready' && !uiKeyNoteShown) {
			uiKeyNoteShown = true;
			msg(`SuperFlex window key ${acc}: ${uiKeyStatus}. /8 flex ui opens the window, /8 flex uihotkey sets another key.`);
		}
		if (key && hotkeyStatus !== 'ready' && hotkeyStatus !== 'starting' && !hotkeyErrorShown) {
			hotkeyErrorShown = true;
			msg(`SuperFlex hotkey ${key}: ${hotkeyStatus}.`);
		}
		pushState();
	});
	mod.game.on('leave_game', () => {
		sent = null;
		lastLoc = null;
		lastOutName = null;
		resetIndicator();
		resetInstant();
		pushState();
	});

	// ---- start ----
	if (cleanKey(mod.settings.hotkey) && hotkeyMode() === 'hold') mod.settings.enabled = false; // hold mode: off until the key is held
	registerUiKey();
	if (cleanKey(mod.settings.hotkey)) startHotkey();

	this.destructor = () => {
		// unload / reload while in the game: take the icon away (a closed connection just drops it)
		if (indicatorShown && mod.game.isIngame) {
			try { mod.send('S_ABNORMALITY_END', '*', { target: mod.game.me.gameId, id: indicatorShown }); } catch (e) { /* connection gone */ }
		}
		resetIndicator();
		resetInstant();
		active = false;
		stopHotkey(false);
		unregisterUiKey();
		closeUi();
		if (conn.sendServer === sendServer) {
			if (ownSend) conn.sendServer = origSend;
			else delete conn.sendServer;
		}
		if (d.handle === handle) {
			if (ownHandle) d.handle = origHandle;
			else delete d.handle;
		}
	};
};
