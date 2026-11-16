# 🏎 Tilt Racer

A local party game: **the big screen is the game, your phone is the steering wheel.**

No accounts, no internet, no app install. The laptop runs a tiny Node server, the phone opens a web page, and the two talk over your Wi-Fi.

- **Big screen**: top-down 3-lane highway, traffic cones and barrels, last racer standing wins.
- **Phone**: tilt to steer (with a big two-button D-pad as fallback).
- **Players**: up to 8 phones at once.
- **Lives**: 3 per racer. Score climbs with distance and clean passes.

---

## Run it

```bash
cd tilt-racer
npm install      # first time only
npm start
```

You'll see something like:

```
──────────────────────────────────────────────────────────
  🏎  TILT RACER
──────────────────────────────────────────────────────────
  Big screen :  http://localhost:3000
  Phone      :  http://192.168.1.42:3000/c        (buttons only)
  Phone+Tilt :  https://192.168.1.42:3443/c      (accept the cert once)
──────────────────────────────────────────────────────────
```

1. Open **`http://localhost:3000`** on the laptop and put it on the TV / fullscreen it (`F`).
2. Scan the QR code with a phone (or type the room code).
3. On the phone: accept the certificate warning once, tap **Enable tilt**, hold the phone how you'll race, and steer.
4. Press **Space** (or tap *Start race*) on the big screen.

> Everyone must be on the same Wi-Fi. If the host laptop is on a VPN, turn it off — phones can't reach it through the tunnel.

### Why HTTPS for the phone?

Mobile browsers only allow motion sensors on **secure origins**. `localhost` counts as secure (that's why the big screen runs on plain HTTP), but a LAN IP does not. So the server also listens on `:3443` with a self-signed certificate and shows the QR code for that address.

The certificate warning is expected — accept it once per phone. Tilt then works. **The pedals always work**, with or without HTTPS.

If you have [`mkcert`](https://github.com/FiloSottile/mkcert) installed, you can replace `certs/cert.pem` and `certs/key.pem` with locally-trusted ones and skip the warning entirely.

```bash
mkcert -install
mkcert -cert-file tilt-racer/certs/cert.pem -key-file tilt-racer/certs/key.pem \
  192.168.1.42 localhost 127.0.0.1
```

---

## Controls

| Action | Big screen | Phone |
| --- | --- | --- |
| Start race | `Space` / `Enter` | — |
| Race again | `R` | — |
| Back to lobby | `Esc` | — |
| Fullscreen | `F` | first tap |
| Sound | `M` | — |
| Steer | — | tilt, or hold ◀ / ▶ |
| Calibrate neutral | — | **Calibrate** (after enabling tilt) |
| Reverse steering | — | **Invert** |

Tilt sensitivity is 20° of roll for full lock, with a small deadzone. If the kart fights you, tap **Calibrate** while holding the phone still, or **Invert**.

---

## How it works

```
phone  ──axis(-1..1)──▶  relay (WebSocket)  ──▶  big screen (authoritative sim)
```

- The server never simulates anything; it only routes messages inside a room and enforces limits (8 players, 60 input messages/sec/client).
- The host owns all game state, so a laggy phone can't cheat or desync the race.
- Phones reconnect automatically and keep their identity (stored player id), so a locked screen or a Wi-Fi blip doesn't kick you out mid-race.

```
tilt-racer/
├─ server.js              # static server + WebSocket relay + QR + TLS
├─ public/
│  ├─ index.html          # big screen
│  ├─ controller.html     # phone
│  ├─ css/host.css
│  ├─ css/controller.css
│  └─ js/
│     ├─ host.js          # canvas game + input handling
│     └─ controller.js    # tilt/buttons + reconnect
└─ certs/                 # generated on first run (gitignored)
```

## Tests

The relay has a headless smoke test (no browser needed). With the server running:

```bash
npm test
```

It checks room creation, joining, input relay, directed + broadcast messages, disjoint colours, disconnect notices and bad room codes.

## Tuning
In `public/js/host.js`:

- `RACE_SECONDS` — race length (default 120s).
- `START_LIVES` — lives per racer (default 3).
- In `update()`: `base = 340 + ...` is the speed curve; `0.92` is steering speed.
- In `spawnRow()`: `slots = 6` and the two-slot guaranteed gap. Lower `slots` for an easier road.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Phone can't open the page | Same Wi-Fi? VPN off? Windows Firewall may need to allow Node on ports 3000/3443. |
| Tilt button does nothing | Phone must be on the `https://` address. Accept the cert, reload, tap Enable tilt again. |
| Steering is backwards | Tap **Invert**. |
| Steering drifts on its own | Tap **Calibrate** while holding still. |
| Room not found | The big screen restarted and got a new code — rescan the QR. |

Windows firewall one-liner (run as admin):

```powershell
New-NetFirewallRule -DisplayName "Tilt Racer" -Direction Inbound -Protocol TCP -LocalPort 3000,3443 -Action Allow -Profile Private
```
