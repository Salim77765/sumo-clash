# Sumo Clash

A phone-friendly sumo party game for 2 to 4 friends. Drag to move your wrestler. Push the others out of the straw ring. The last one in wins the round. First to 3 points wins the match.

## Run it

You need Node.js 18 or newer.

```
cd sumo-clash
npm install
npm start
```

The server prints two addresses:

- `http://localhost:3000` — open this on this computer.
- `http://<your-ip>:3000` — open this on a phone that is on the same Wi-Fi.

The phone and the computer must be on the same network. To play over the internet, put the server on a public host later (for example a small cloud server with Node.js).

## Play

1. Type your name.
2. **Practice vs Bots** starts a solo match at once.
3. **Create Room** makes a room with a 4-letter code. Friends open the same page, type the code and tap **Join**.
4. In the lobby the host picks the ring, can add or remove bots, then taps **Start Round**.

## Controls

- **Move:** drag anywhere on the ring (a joystick appears under your finger). On a computer use WASD or arrow keys.
- **Dash** (space on a computer): a fast palm thrust. Big push on hit. Cooldown 2.2 s.
- **Stomp** (F or Shift on a computer): a shockwave that throws everyone nearby away. Cooldown 6 s.

The small ring under your wrestler shows which one is you. Your wrestler also has its name above its head.

## Rings (levels)

| Ring | Effect |
| --- | --- |
| Classic Dohyo | Clay ring, normal grip. Starts closing in slowly after 16 s. |
| Ice Ring | Slippery floor. You slide far and cannot stop fast. |
| Tiny Ring | Small ring. Fast knockouts. |
| Shrinking Ring | The ring starts closing in after 2 s, down to a small circle. |

## Files

- `server.js` — web server, WebSocket rooms, round flow and scores.
- `sim.js` — shared game logic: movement, pushing, techniques, bots, levels.
- `public/index.html`, `public/style.css`, `public/game.js` — the phone app (menu, lobby, arena, wrestlers, HUD).
- `tools/` — checks: `test-sim.js` (rules), `test-ws.js` (online flow), `test-client.js` (client drawing and input on a fake browser), `bench.js` (round length tuning).

Run all checks with `npm test`.

## Android app

The app is a Capacitor wrapper (`android/` folder) around the same web game.
On first launch it asks for the game server address (default `http://<your-ip>:3000`,
saved afterwards) and connects to it — so the Node server must be running and
reachable on the same Wi-Fi, or use a public host address.

Build the debug APK:

```
npm run android:apk
```

Output: `android/app/build/outputs/apk/debug/app-debug.apk`.
Copy it to a phone and install (allow "install unknown apps" when prompted).
Requires the Android SDK at `C:\Users\sahab\Android\Sdk` (or edit
`android/local.properties` → `sdk.dir`).

## Notes

- The wrestlers are drawn in code as clear cartoon sumo figures (skin, hair with topknot, belt, faces that change with the action). They are not photo-real.
- If a player closes the page mid-round, that wrestler leaves the ring.
- Scores and rooms live in memory on the server. A restart clears them.
