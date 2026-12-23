// Friends and the table: every page can be reached and left, what each key and click asks of the
// service, what is said before anything is opened to the network, and that nothing overflows.
import { describe, expect, it } from 'vitest';

import { DEFAULT_KEYMAPS } from '../../../engine/input/index.js';
import { BUILTIN_THEMES, GLYPH_CONTRAST, h } from '../../../tui/index.js';
import { renderUi } from '../../../tui/testing/render.js';
import type { LanSnapshot } from '../../contracts/index.js';
import { fakeFriend, fakeLan, fakeSeat, fakeTable, lanOn, type FakeLan } from '../../net/testing/fake-lan.js';
import { HubShell, SHELL_KEYMAPS } from '../shell.js';
import { faintWords } from '../testing/contrast.js';
import { FAKE_NOW, fakeClock, fakeServices, type FakeServices } from '../testing/fakes.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';
import type { RenderShellOptions } from '../testing/render-shell.js';

closePagesAfterEach();

const WINDOWS = [
  [60, 20],
  [80, 24],
  [100, 30],
  [120, 36],
  [160, 48],
  [200, 60],
] as const;

const BO = fakeFriend('Bo', { online: true, table: { open: true, seatsTaken: 1, seatsTotal: 2, playing: false, game: 'Pond Stones' } });
const CY = fakeFriend('Cy', { fingerprint: 'QQ11-2233-4455', lastSeenAt: FAKE_NOW - 3 * 86_400_000 });
const NEARBY = [
  { id: 'a', name: 'Bo', address: '192.168.1.31:47777', compatible: true, friend: BO.key },
  { id: 'b', name: 'Pip', address: '192.168.1.40:47777', compatible: true },
  { id: 'c', name: 'Old Duck', address: '192.168.1.41:47777', compatible: false },
];
const HELP = ['Both computers need Ducky Games open on the Friends screen, on the same Wi-Fi.', 'Guest and office Wi-Fi often keep devices apart. Try a home network or a phone hotspot.', 'Or type the address on their screen, like 192.168.1.20:47777.', 'Check System Settings → Privacy & Security → Local Network: Ghostty must be on.'];
const PROBLEM = 'Another program uses port 47777. Close it, or choose another port in Settings, under Friends.';

const LEFT = { text: 'Bo closed Ducky Games or turned Friends off.', tone: 'info', at: FAKE_NOW } as const;
const both = [BO, CY];
const crowd = [...both, ...['Dot', 'Eve', 'Fin', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit', 'Lou', 'Mo', 'Ned', 'Oz', 'Pat', 'Quin', 'Ray'].map((n) => fakeFriend(n))];
const options = Array.from({ length: 8 }, (_, i) => ({ key: `o${i}`, label: `Option ${i}`, value: 'a', values: [{ value: 'a', label: 'Something' }, { value: 'b', label: 'Other' }] }));
/** Every page, by its path, in each state worth looking at. */
const PAGES: Readonly<Record<string, readonly [string, () => LanSnapshot | undefined]>> = {
  off: ['', () => undefined],
  hello: ['hello', () => undefined],
  starting: ['', () => lanOn({ state: 'starting' })],
  failed: ['', () => lanOn({ state: 'failed', problem: PROBLEM })],
  alone: ['', () => lanOn()],
  friends: ['', () => lanOn({ friends: both, notice: { text: 'Bo left the table.', tone: 'info', at: FAKE_NOW }, problem: 'Port 47777 is in use by another program, so this time Ducky Games listens on 50123.' })],
  crowd: ['', () => lanOn({ friends: crowd })],
  all: ['all', () => lanOn({ friends: crowd })],
  join: ['join', () => lanOn({ friends: both })],
  'join nobody': ['join', () => lanOn({ friends: [CY] })],
  'join by address': ['join/address', () => lanOn({ friends: both })],
  add: ['add', () => lanOn()],
  code: ['add/code', () => lanOn({ pairing: { state: 'offering', code: '7K2-M9Q', expiresInMs: 272_000 } })],
  who: ['add/who', () => lanOn({ friends: both, nearby: NEARBY })],
  'who, nobody': ['add/who', () => lanOn({ nobodyHelp: HELP })],
  'who, trouble': ['add/who', () => lanOn({ discovery: { state: 'trouble', text: 'macOS blocked the local network for Ghostty. Turn it on in System Settings → Privacy & Security → Local Network, then reopen Ducky Games. Joining by address needs the same permission.' } })],
  'who by address': ['add/address', () => lanOn()],
  'their code': ['add/enter/192.168.1.40:47777', () => lanOn({ nearby: NEARBY })],
  friend: ['friend/key-Bo', () => lanOn({ friends: [{ ...BO, record: { wins: 12, losses: 10, draws: 3 } }] })],
  rename: ['friend/key-Bo/rename', () => lanOn({ friends: both })],
  remove: ['friend/key-Bo/remove', () => lanOn({ friends: both })],
  you: ['you', () => lanOn({ addresses: ['192.168.1.20:47777', '10.0.0.4:47777'] })],
  name: ['name', () => lanOn()],
  'table, joining': ['', () => lanOn({ friends: both, table: fakeTable('guest', { status: 'joining' }) })],
  'table, hosting': ['', () => lanOn({ friends: both, table: fakeTable('host', { startBlock: 'Waiting for a second player.', seats: [fakeSeat(0, 'Ada', { you: true, ready: true }), fakeSeat(1, '')] }) })],
  'table, many options': ['', () => lanOn({ friends: both, table: fakeTable('host', { game: { id: 'x', title: 'Pond Stones', options }, games: [{ id: 'x', title: 'Pond Stones' }, { id: 'y', title: 'Chess' }] }) })],
  'table, guest': ['', () => lanOn({ friends: both, notice: { text: 'Ada is back.', tone: 'success', at: FAKE_NOW }, table: fakeTable('guest') })],
  playing: ['', () => lanOn({ friends: both, table: fakeTable('host', { phase: 'playing' }) })],
  held: ['', () => lanOn({ friends: both, notice: { text: 'No pauses left in this match.', tone: 'error', at: FAKE_NOW }, table: fakeTable('host', { phase: 'playing', held: true, heldText: "Waiting for Bo's computer (0:24). The match goes on when it is back.", seats: [fakeSeat(0, 'Ada', { you: true }), fakeSeat(1, 'Bo', { liveness: 'waiting', graceLeftMs: 24_000 })] }) })],
  finished: ['', () => lanOn({ friends: both, notice: LEFT, table: fakeTable('host', { phase: 'finished', result: 'You won.', end: { kind: 'end', title: 'You won', outcome: 'win' } }) })],
};

function open(lan: FakeLan, path = '', more: Omit<RenderShellOptions, 'at' | 'services'> = {}): Page {
  return openPage(`multiplayer${path === '' ? '' : `/${path}`}`, { services: { lan }, ...more });
}
const flat = (s: Page): string => {
  s.ui.paint();
  return s.text().replace(/[▀▄█\s]+/g, ' ');
};
const focused = (s: Page): string | null | undefined => s.ui.root.focused();

describe('every page of Friends', () => {
  it.each(WINDOWS)('fits at %ix%i, with pictures and without, and speaks plainly', (width, height) => {
    for (const [name, [path, make]] of Object.entries(PAGES)) {
      for (const tier of [3, 0] as const) {
        const snap = make();
        const s = open(snap === undefined ? fakeLan() : fakeLan(snap), path, { width, height, tier });
        s.pass(120);
        const where = `${name} ${width}x${height} tier ${tier}`;
        expect(s.lines().length, where).toBeLessThanOrEqual(height);
        for (const l of s.lines()) expect([...l].length, where).toBeLessThanOrEqual(width);
        // The way back is always there, and nothing speaks the code's language.
        expect(s.lines().at(-1), where).toMatch(/Esc|Done/);
        expect(s.text(), where).not.toMatch(/\bLAN\b|Provider|Multiplayer|Phase/);
        // eslint-disable-next-line no-control-regex
        if (tier === 0) expect(s.text(), where).not.toMatch(/[^\u0000-\u007f]/);
        // The keys work: something is focused.
        expect(focused(s), where).toBeTruthy();
      }
    }
  }, 20_000);

  it('can be left with Esc, without asking anything of the network', () => {
    for (const [name, [path, make]] of Object.entries(PAGES)) {
      if (path === '') continue;
      const snap = make();
      const lan = snap === undefined ? fakeLan() : fakeLan(snap);
      const s = open(lan, path, { tier: 0 });
      s.keys('escape');
      s.pass(400);
      expect(s.text(), name).toContain('My Duck');
      expect(s.overlayOpen, name).toBe(false);
      expect(lan.calls.filter((c) => c !== 'offerCode' && c !== 'cancelCode'), name).toEqual([]);
    }
  });
});

describe('turning Friends on', () => {
  it('says what others will see before anything is opened, and only then turns it on', () => {
    const lan = fakeLan();
    const s = open(lan);
    expect(s.text()).toContain('Play with a friend on the same Wi-Fi.');
    s.keys('enter');
    expect(lan.calls).toEqual([]);
    expect(flat(s)).toContain('Never your user name, computer name or sessions.');
    s.keys('enter');
    expect(lan.calls).toEqual(['markExplained', 'setEnabled true']);
    // On its way: the explainer closes by itself.
    lan.set({ state: 'starting' });
    s.pass(400);
    expect(s.text()).toContain('Turning on…');
    lan.set({ state: 'on' });
    s.pass(400);
    expect(s.text()).toContain('Add a friend');
  });

  it('says it once: after that one press turns it on', () => {
    const lan = fakeLan({ ...lanOn(), state: 'off', explained: true });
    const s = open(lan);
    s.keys('enter');
    expect(lan.calls).toEqual(['setEnabled true']);
  });

  it('shows a problem in words with a way out', () => {
    const lan = fakeLan(lanOn({ state: 'failed', problem: PROBLEM }));
    const s = open(lan, '', { width: 80, height: 24 });
    expect(flat(s)).toContain(PROBLEM);
    s.keys('enter', 'right', 'enter');
    expect(lan.calls).toEqual(['refresh', 'setEnabled false']);
  });

  it('is turned off again on the page about you', () => {
    const lan = fakeLan(lanOn({ friends: both }));
    const s = open(lan);
    s.press('You');
    s.pass(400);
    expect(s.text()).toContain('Friends reach you at 192.168.1.20:47777');
    expect(s.text()).toContain('7K2M-9QXD-HA41');
    s.press('Turn off');
    expect(lan.calls).toEqual(['setEnabled false']);
    // Off: the page goes, the first one says so.
    lan.set({ state: 'off' });
    s.pass(400);
    expect(s.text()).toContain('Play with a friend on the same Wi-Fi.');
  });

  it('is a page that says so in a hub without it', () => {
    const { lan: _none, ...services } = fakeServices();
    void _none;
    const ui = renderUi(h(HubShell, { services: services as FakeServices, section: 'multiplayer' }), { width: 80, height: 24, tier: 0, keymaps: [...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS], now: services.now });
    expect(ui.text()).toContain('Not in this window.');
    ui.key('escape');
    expect(ui.text()).toContain('Trophies');
    ui.unmount();
  });
});

describe('the first page', () => {
  it('leads to adding a friend while there is none', () => {
    const lan = fakeLan(lanOn());
    const s = open(lan);
    expect(focused(s)).toBe('friends.add');
    expect(flat(s)).toContain('You pair once, with a short code.');
    // Nobody could sit down yet.
    expect(s.text()).not.toMatch(/Host a game|Join a friend/);
    // The first friend turns up: hosting is the thing to do now.
    lan.set({ friends: [BO] });
    s.pass(80);
    expect(s.text()).toContain('Host a game');
  });

  it('hosts with one press, and shows who is here', () => {
    const lan = fakeLan(lanOn({ friends: both }));
    const s = open(lan);
    expect(s.text()).toMatch(/Bo +hosting/);
    expect(s.text()).toMatch(/Cy +seen 3 days ago/);
    expect(s.text()).toMatch(/Join a friend +1 open/);
    s.keys('enter');
    expect(lan.calls).toEqual(['hostTable']);
  });

  it('cannot host without a game to play, and says so', () => {
    const lan = fakeLan(lanOn({ friends: both, games: 0 }));
    const s = open(lan);
    expect(flat(s)).toContain('No game here can be played with friends.');
    s.press('Host a game');
    expect(lan.calls).toEqual([]);
  });

  it('shows the latest news for a minute, and test conditions for as long as they last', () => {
    const note = 'Test network conditions are on (lossy).';
    const s = open(fakeLan(lanOn({ friends: both, notice: { text: 'Bo left the table.', tone: 'info', at: FAKE_NOW }, testConditions: note })));
    expect(flat(s)).toContain('Bo left the table.');
    expect(flat(s)).toContain(note);
    const later = open(fakeLan(lanOn({ friends: both, notice: { text: 'Bo left the table.', tone: 'info', at: FAKE_NOW - 61_000 } })));
    expect(later.text()).not.toContain('Bo left the table.');
    expect(later.text()).not.toContain('Test network');
  });

  it.each(WINDOWS)('reaches every friend at %ix%i, however many there are', (width, height) => {
    const s = open(fakeLan(lanOn({ friends: crowd })), '', { width, height, tier: 0 });
    // A tall list holds them all; elsewhere the last place says how many more there are.
    if (s.find(' more') === undefined) {
      expect(s.text()).toContain('Ray');
      return;
    }
    s.press(' more');
    s.pass(400);
    for (let i = 0; i < crowd.length; i++) s.keys('down');
    expect(s.text()).toContain('Ray');
    s.keys('enter');
    s.pass(400);
    expect(s.text()).toContain('Rename');
    expect(s.text()).toContain('Ray');
  });
});

describe('adding a friend', () => {
  it('shows my code while the page is open, and takes it back on leaving', () => {
    const lan = fakeLan(lanOn());
    const s = open(lan, '', { tier: 0 });
    s.keys('enter', 'enter');
    expect(lan.calls).toEqual(['offerCode']);
    lan.set({ pairing: { state: 'offering', code: 'ABC-DEF', expiresInMs: 299_000 } });
    expect(s.text()).toContain('ABC-DEF');
    expect(flat(s)).toContain('at 192.168.1.20:47777');
    expect(flat(s)).toContain('Works once, for 4:59');
    s.keys('escape');
    s.pass(80);
    expect(lan.calls).toEqual(['offerCode', 'cancelCode']);
  });

  it('shows a code the service gives at once, before the page is painted', () => {
    const lan = fakeLan(lanOn());
    lan.offerCode = () => lan.set({ pairing: { state: 'offering', code: '7K2-M9Q', expiresInMs: 300_000 } });
    const s = open(lan, 'add/code', { tier: 0 });
    expect(s.text()).toContain('7K2-M9Q');
  });

  it('says when the code has run out, and makes a new one', () => {
    const lan = fakeLan(lanOn({ pairing: { state: 'offering', code: 'ABC-DEF', expiresInMs: 1_000 } }));
    const s = open(lan, 'add/code', { tier: 0 });
    lan.set({ pairing: { state: 'idle', text: 'The code ran out.', tone: 'error' } });
    expect(s.text()).toContain('The code ran out.');
    expect(s.text()).not.toContain('ABC-DEF');
    s.keys('enter');
    expect(lan.calls).toEqual(['offerCode', 'offerCode']);
  });

  it('goes back to the first page once the friend is there', () => {
    const lan = fakeLan(lanOn());
    const s = open(lan, '', { tier: 0 });
    s.keys('enter', 'enter');
    lan.set({ pairing: { state: 'offering', code: 'ABC-DEF' } });
    lan.set({ friends: [BO], pairing: { state: 'idle', text: 'You and Bo are friends now.', tone: 'success' } });
    s.pass(80);
    expect(s.text()).toContain('You and Bo are friends now.');
    s.keys('enter');
    s.pass(800);
    expect(s.text()).toContain('Host a game');
    // The pages closed down to the first one; the next visit opens normally.
    s.press('Add a friend');
    s.pass(400);
    expect(s.text()).toContain('Show my code');
  });

  it("takes a neighbour's code: Enter on the name, then the code", () => {
    const lan = fakeLan(lanOn({ friends: both, nearby: NEARBY }));
    const s = open(lan, 'add/who', { tier: 0 });
    // Bo is a friend already.
    expect(s.text()).not.toMatch(/Bo +192/);
    expect(s.text()).toMatch(/Old Duck +other version/);
    s.keys('down', 'enter');
    expect(s.text()).toContain('Who is it?');
    s.keys('up', 'enter');
    s.pass(400);
    expect(focused(s)).toBe('friends.code');
    s.ui.type('7k2-m9q');
    s.keys('enter');
    expect(lan.calls).toEqual(['pairWith 192.168.1.40:47777 7K2-M9Q']);
    lan.set({ pairing: { state: 'joining', text: 'Pairing with Pip…' } });
    expect(s.text()).toContain('Pairing with Pip');
    lan.set({ pairing: { state: 'idle', text: 'That code did not match. Ask your friend for a new one.', tone: 'error' } });
    expect(flat(s)).toContain('That code did not match.');
    // The field is still there: correct it and try again.
    s.keys('backspace');
    s.ui.type('R');
    s.keys('enter');
    expect(lan.calls.at(-1)).toBe('pairWith 192.168.1.40:47777 7K2-M9R');
  });

  it('does not take an old success for a new one', () => {
    const lan = fakeLan(lanOn({ friends: [CY], nearby: NEARBY, pairing: { state: 'idle', text: 'You and Cy are friends now.', tone: 'success' } }));
    const s = open(lan, 'add/enter/192.168.1.40:47777', { tier: 0 });
    s.ui.type('ABC-DEF');
    s.keys('enter');
    expect(s.text()).not.toContain('You and Cy are friends now.');
    lan.set({ pairing: { state: 'joining' } });
    lan.set({ friends: both, pairing: { state: 'idle', text: 'You and Bo are friends now.', tone: 'success' } });
    expect(s.text()).toContain('You and Bo are friends now.');
  });

  it('takes an address when nobody shows up, says why nobody might, and looks again', () => {
    const lan = fakeLan(lanOn({ nobodyHelp: HELP }));
    const s = open(lan, 'add/who');
    expect(flat(s)).toContain('Guest and office Wi-Fi often keep devices apart.');
    s.press('Look again');
    expect(lan.calls).toEqual(['refresh']);
    s.press('Type an address');
    s.pass(400);
    // Digits go into the field, not to the hub.
    s.ui.type('192.168.1.31');
    s.keys('enter');
    s.pass(400);
    expect(focused(s)).toBe('friends.code');
    s.ui.type('ABC-DEF');
    s.keys('enter');
    expect(lan.calls.at(-1)).toBe('pairWith 192.168.1.31 ABC-DEF');
  });
});

describe('one friend', () => {
  it('is joined, or renamed, by keyboard', () => {
    const lan = fakeLan(lanOn({ friends: [{ ...BO, record: { wins: 2, losses: 1, draws: 0 } }] }));
    const s = open(lan, 'friend/key-Bo');
    expect(flat(s)).toContain('Hosting · you have 2 wins, 1 loss, 0 draws');
    expect(s.text()).toContain('7FYA-1V3J-AP3S');
    s.keys('enter');
    expect(lan.calls).toEqual(['joinFriend key-Bo']);
    s.keys('right', 'enter');
    s.pass(400);
    expect(focused(s)).toBe('friends.name');
    s.ui.type(' 2');
    s.keys('enter');
    s.pass(400);
    expect(lan.calls.at(-1)).toBe('renameFriend key-Bo Bo 2');
    expect(s.text()).toContain('Join their game');
  });

  it('shows no record before the first match, and no way in while nobody hosts', () => {
    const s = open(fakeLan(lanOn({ friends: [CY] })), 'friend/key-Cy');
    expect(flat(s)).toContain('Seen 3 days ago');
    expect(s.text()).not.toMatch(/you have|Join/);
  });

  it('is removed only on purpose: "Keep" has the focus', () => {
    const lan = fakeLan(lanOn({ friends: both }));
    const s = open(lan, '', { tier: 0 });
    s.press('Cy');
    s.pass(400);
    s.press('Remove');
    s.pass(400);
    expect(focused(s)).toBe('friends.keep');
    s.keys('enter');
    s.pass(400);
    expect(lan.calls).toEqual([]);
    s.press('Remove');
    s.pass(400);
    s.keys('right', 'enter');
    expect(lan.calls).toEqual(['removeFriend key-Cy']);
    // Gone: its pages close by themselves.
    lan.set({ friends: [BO] });
    s.pass(800);
    expect(s.text()).toContain('Host a game');
  });
});

describe('your name', () => {
  it('is changed on its own page, and a refusal is said there', () => {
    const lan = fakeLan(lanOn());
    const set = lan.setName.bind(lan);
    lan.setName = (name) => (name === '' ? 'Type a name first.' : set(name));
    const s = open(lan, 'you');
    s.keys('enter');
    s.pass(400);
    for (let i = 0; i < 3; i++) s.keys('backspace');
    s.keys('enter');
    expect(s.text()).toContain('Type a name first.');
    s.ui.type('Quackers');
    s.keys('enter');
    expect(lan.calls).toEqual(['setName Quackers']);
    s.pass(400);
    expect(s.text()).toContain('Change name');
  });
});

describe('joining', () => {
  it('lists the friends who host, and sits down with Enter', () => {
    const lan = fakeLan(lanOn({ friends: both }));
    const s = open(lan);
    s.press('Join a friend');
    s.pass(400);
    expect(s.text()).toMatch(/Bo +Pond Stones · 1 of 2/);
    expect(s.text()).not.toMatch(/Cy +/);
    s.keys('enter');
    expect(lan.calls).toEqual(['joinFriend key-Bo']);
    // The table is what comes next, and Esc from it leads home, not back to the list.
    lan.set({ table: fakeTable('guest') });
    s.pass(400);
    expect(s.text()).toContain("I'm ready");
    s.keys('escape');
    s.pass(400);
    expect(s.text()).not.toMatch(/I'm ready|Type an address/);
  });

  it('joins by address with the keyboard; the answer shows there', () => {
    const lan = fakeLan(lanOn({ friends: [CY], notice: { text: 'Old news.', tone: 'info', at: FAKE_NOW - 1000 } }));
    const s = open(lan, 'join', { width: 80, height: 24 });
    s.keys('enter');
    s.pass(400);
    s.ui.type('10.0.0.7:47777');
    expect(s.text()).toContain('10.0.0.7:47777');
    s.keys('enter');
    expect(lan.calls).toEqual(['joinAt 10.0.0.7:47777']);
    expect(s.text()).toContain('Looking for them…');
    lan.set({ notice: { text: 'Nobody answered at 10.0.0.7:47777.', tone: 'error', at: FAKE_NOW + 5000 } });
    expect(s.text()).toContain('Nobody answered at 10.0.0.7:47777.');
  });
});

describe('the table before a match', () => {
  it('seats the players on the pond and says what it waits for', () => {
    const lan = fakeLan(lanOn({ friends: both, table: fakeTable('host', { startBlock: 'Waiting for Bo to be ready.' }) }));
    const s = open(lan, '', { width: 80, height: 24 });
    expect(s.text()).toContain('Ada (you)');
    expect(s.text()).toMatch(/ready +not ready/);
    expect(s.text()).toContain('Waiting for Bo to be ready.');
    // Start has the focus from the beginning, so Enter never lands on Close; it does nothing yet.
    expect(focused(s)).toBe('table.start');
    s.keys('enter');
    expect(lan.calls).toEqual([]);
    lan.set({ table: fakeTable('host', { seats: [fakeSeat(0, 'Ada', { you: true, ready: true }), fakeSeat(1, 'Bo', { ready: true })] }) });
    expect(s.text()).toContain('Everybody is ready.');
    s.keys('enter', 'right', 'enter');
    expect(lan.calls).toEqual(['start', 'leaveTable']);
  });

  it('picks the game and its options with ←→', () => {
    const games = [{ id: 'pond-stones', title: 'Pond Stones' }, { id: 'chess', title: 'Chess' }];
    const lan = fakeLan(lanOn({ friends: both, table: fakeTable('host', { games }) }));
    const s = open(lan);
    expect(s.text()).toContain('Pile · 21');
    expect(s.ui.root.focus('table.option.pile')).toBe(true);
    s.keys('right');
    expect(s.ui.root.focus('table.game')).toBe(true);
    s.keys('right');
    expect(lan.calls).toEqual(['setOption pile large', 'chooseGame chess']);
  });

  it('while a seat is free, gives the address and leads to adding a friend', () => {
    const lan = fakeLan(lanOn({ friends: both, table: fakeTable('host', { seats: [fakeSeat(0, 'Ada', { you: true, ready: true }), fakeSeat(1, '')], startBlock: 'Waiting for a second player.' }) }));
    const s = open(lan, '', { tier: 0 });
    expect(s.text()).toContain('Free seat');
    expect(s.text()).toContain('Friends can also join at 192.168.1.20:47777');
    s.press('Add a friend');
    s.pass(400);
    expect(s.text()).toContain('Show my code');
    s.keys('escape');
    s.pass(400);
    // The table is still there, and nobody left it.
    expect(s.text()).toContain('Free seat');
    expect(lan.calls).toEqual([]);
  });

  it('a guest says when it is ready and reads what the host chose', () => {
    const lan = fakeLan(lanOn({ friends: both, table: fakeTable('guest') }));
    const s = open(lan, '', { width: 80, height: 24 });
    expect(s.text()).toContain("Bo's table");
    expect(s.text()).toContain('Pile 21');
    expect(s.text()).not.toContain('Start');
    s.keys('enter');
    expect(lan.calls).toEqual(['setReady true']);
    lan.set({ table: fakeTable('guest', { seats: [fakeSeat(0, 'Bo', { ready: true }), fakeSeat(1, 'Ada', { you: true, ready: true })] }) });
    expect(s.text()).toContain('Waiting for Bo to start.');
    s.keys('enter');
    expect(lan.calls.at(-1)).toBe('setReady false');
    lan.set({ table: fakeTable('guest', { status: 'joining' }) });
    expect(s.text()).toContain('Asking Bo for a seat.');
    s.press('Leave');
    expect(lan.calls.at(-1)).toBe('leaveTable');
  });
});

describe('a match at the table', () => {
  const table = (patch: Parameters<typeof fakeTable>[1]): LanSnapshot => lanOn({ friends: both, table: fakeTable('host', { phase: 'playing', ...patch }) });

  it('a match on its own screen: the way back to it, and giving up', () => {
    const lan = fakeLan(table({}));
    const s = open(lan);
    expect(focused(s)).toBe('table.game');
    s.keys('enter');
    expect(s.commands).toContainEqual({ type: 'game.match' });
    s.keys('right', 'enter');
    expect(lan.calls).toEqual(['forfeit']);
    // Digits are the hub's, not moves.
    expect(s.lines().at(-1)).not.toMatch(/1-9/);
  });

  it('after a match on its own screen: who won and why, and a rematch first', () => {
    const lan = fakeLan(table({ phase: 'finished', result: 'Bo gave up. You win.', end: { kind: 'end', title: 'You won', line: 'Bo gave up.', outcome: 'win' } }));
    const s = open(lan, '', { width: 80, height: 24, tier: 0 });
    expect(s.text()).toContain('You won');
    expect(s.text()).toContain('Bo gave up.');
    expect(focused(s)).toBe('table.rematch');
    s.keys('enter');
    expect(lan.calls).toEqual(['rematch true']);
  });

  it('says at the table what happened to the others, for a moment, and nothing moves', () => {
    const at = (notice?: LanSnapshot['notice']): Record<string, LanSnapshot> => ({
      lobby: lanOn({ friends: both, ...(notice !== undefined ? { notice } : {}), table: fakeTable('guest') }),
      playing: lanOn({ friends: both, ...(notice !== undefined ? { notice } : {}), table: fakeTable('host', { phase: 'playing' }) }),
      finished: lanOn({ friends: both, ...(notice !== undefined ? { notice } : {}), table: fakeTable('host', { phase: 'finished', result: 'Bo left, so the match is over. You win.', end: { kind: 'end', title: 'You won', line: 'Bo did not come back.', outcome: 'win' } }) }),
    });
    for (const phase of ['lobby', 'playing', 'finished']) {
      const news = open(fakeLan(at(LEFT)[phase]), '', { tier: 0 });
      const old = open(fakeLan(at({ ...LEFT, at: FAKE_NOW - 13_000 })[phase]), '', { tier: 0 });
      expect(flat(news), phase).toContain(LEFT.text);
      expect(old.text(), phase).not.toContain(LEFT.text);
      // The buttons stand where they stood.
      const row = (s: Page): number => s.lines().findIndex((l) => /Leave|Give up|Rematch/.test(l));
      expect(row(news), phase).toBeGreaterThan(0);
      expect(row(news), phase).toBe(row(old));
    }
  });

  it('Esc leaves the table open: it is there again on the next visit', () => {
    const lan = fakeLan(table({}));
    const s = open(lan);
    s.keys('escape');
    s.pass(400);
    expect(s.text()).not.toContain('Give up');
    expect(lan.calls).toEqual([]);
  });

  it('afterwards: the result, a rematch, another game', () => {
    const over = { phase: 'finished' as const, end: { kind: 'end' as const, title: 'You won', line: 'Bo did not come back.', outcome: 'win' as const } };
    const lan = fakeLan(table({ ...over, result: 'You won.' }));
    const s = open(lan, '', { width: 80, height: 24, tier: 0 });
    expect(s.text()).toContain('You won');
    expect(focused(s)).toBe('table.rematch');
    s.keys('enter', 'right', 'enter');
    expect(lan.calls).toEqual(['rematch true', 'toLobby']);
    // The other player left: nobody to play again with.
    lan.set({ table: table({ ...over, result: 'Bo left, so the match is over. You win.', seats: [fakeSeat(0, 'Ada', { you: true }), fakeSeat(1, '')] }).table! });
    expect(s.text()).toContain('Bo did not come back.');
    expect(s.text()).not.toContain('Rematch');
    s.press('Close');
    expect(lan.calls.at(-1)).toBe('leaveTable');
  });
});

describe('names from other computers', () => {
  const evil = ['\u001b[2J\u001b[1;1H\u001b[31mPWNED', 'line one\nline two\r\ttab', '\u202eevil\u2066\u200b\u200d', 'x'.repeat(300), '🦆'.repeat(40), 'a\u0300\u0301\u0302\u0303'.repeat(30), '\u0007\u0008\u009b31m\u0000', ''];

  it.each(WINDOWS)('are plain text on every page at %ix%i: no control bytes, nothing out of place', (width, height) => {
    const friends = evil.map((name, i) => fakeFriend(name, { key: `k${i}`, online: i % 2 === 0, table: { open: true, seatsTaken: 1, seatsTotal: 2, playing: false, game: 'Pond Stones' } }));
    const nearby = evil.map((name, i) => ({ id: `n${i}`, name, address: `192.168.1.${40 + i}:47777`, compatible: true }));
    const seats = [fakeSeat(0, evil[0]!, { ready: true }), fakeSeat(1, evil[1]!, { you: true })];
    const base = lanOn({ name: evil[0]!, friends, nearby });
    const cases: (readonly [string, LanSnapshot])[] = [
      ...['', 'all', 'join', 'add/who', 'add/enter/192.168.1.40:47777', 'you', 'name', ...evil.flatMap((_, i) => [`friend/k${i}`, `friend/k${i}/rename`, `friend/k${i}/remove`])].map((path) => [path, base] as const),
      ['', { ...base, table: fakeTable('guest', { hostName: evil[0]!, seats }) }],
      ['', { ...base, table: fakeTable('guest', { status: 'joining', hostName: evil[0]! }) }],
      ['', { ...base, table: fakeTable('guest', { phase: 'playing', hostName: evil[0]!, seats }) }],
    ];
    for (const [path, snap] of cases) {
      for (const tier of [3, 0] as const) {
        const s = open(fakeLan(snap), path, { width, height, tier });
        // eslint-disable-next-line no-control-regex
        expect(s.text().replace(/\n/g, ''), path).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200b]/);
        // Combining marks and joiners sit on the cell of their letter.
        for (const l of s.lines()) expect([...l.replace(/[\p{M}\u200d]/gu, '')].length, JSON.stringify(l)).toBeLessThanOrEqual(width);
        expect(s.lines().at(-1), path).toContain('Esc');
      }
    }
  });
});

// By night, by day and at dusk: the sky's darkest and brightest hours. Every page meets each of them in some theme.
const HOURS = [2, 13, 19] as const;
describe.each(BUILTIN_THEMES.map((t, i) => [t.id, t, i] as const))('in %s', (_, theme, nth) => {
  it.each([
    [160, 48],
    [80, 24],
  ] as const)('every word reads on the pond at %ix%i (3:1)', (width, height) => {
    const faint: string[] = [];
    for (const [i, [name, [path, make]]] of Object.entries(PAGES).entries()) {
      const when = new Date(FAKE_NOW);
      when.setHours(HOURS[(i + nth + (width < 100 ? 1 : 0)) % HOURS.length]!, 0, 0, 0);
      const snap = make();
      const news = snap?.notice !== undefined ? { notice: { ...snap.notice, at: when.getTime() } } : {};
      const lan = snap === undefined ? fakeLan() : fakeLan({ ...snap, ...news });
      const s = openPage(`multiplayer/${path}`.replace(/\/$/, ''), { services: { lan, clock: fakeClock(when.getTime()) }, width, height, tier: 3 });
      s.ui.setTheme(theme.tokens);
      s.ui.paint();
      s.services.clock.advance(800);
      s.ui.paint();
      const words = faintWords(s.ui, width, height, GLYPH_CONTRAST);
      // The one move that cannot be made is faint on purpose.
      faint.push(...(name === 'playing by numbers' ? words.filter((w) => !w.startsWith('"5"')) : words).map((w) => `${name}: ${w}`));
    }
    expect(faint).toEqual([]);
  }, 20_000);
});
