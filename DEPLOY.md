# Deploy (Raspberry Pi)

Backend on `127.0.0.1:8090`. Do **not** set `HUB_DEMO` in production.

## 1. Clone + venv

```bash
git clone https://github.com/tenkejj/outer-haven-hub.git ~/outer-haven-hub
cd ~/outer-haven-hub/backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
# set PIHOLE_APP_PASSWORD=...
```

Edit `config.yaml` (Pi-hole `base_url`, SMART `device`/`mount`, WireGuard `peer_names`).

## 2. Sudoers + systemd

Adjust `User=` / paths for your account (defaults assume `pi` → `/home/pi/outer-haven-hub`):

```bash
# deploy/sudoers-outer-haven-hub — then:
sudo install -m 440 -o root -g root deploy/sudoers-outer-haven-hub /etc/sudoers.d/outer-haven-hub
sudo visudo -cf /etc/sudoers.d/outer-haven-hub

# deploy/outer-haven-hub.service — User=, WorkingDirectory=, EnvironmentFile=, HUB_CONFIG, ExecStart
sudo cp deploy/outer-haven-hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now outer-haven-hub
```

## 3. Caddy (optional LAN / WG)

```caddy
your-hostname.example {
    tls internal
    reverse_proxy 127.0.0.1:8090
}
```

## 4. Kiosk

Autologin → `startx` → Chromium full-screen, e.g.:

```bash
chromium --kiosk --noerrdialogs --disable-infobars http://127.0.0.1:8090/
```

No fixed `--window-size`; use the display resolution.

## 5. Update / rollout (existing install)

On `mother-base` (paths assume `pi` → `/home/pi/outer-haven-hub`):

```bash
cd ~/outer-haven-hub
git fetch origin
# after PR merge into master:
git checkout master && git pull --ff-only origin master
# or to try the PR branch before merge:
# git checkout cursor/command-tower-hub-0813 && git pull --ff-only

# frontend-only (CSS/fonts/JS): restart is enough for StaticFiles;
# Chromium kiosk often caches CSS — hard-refresh or restart the browser.
sudo systemctl restart outer-haven-hub

# if backend deps changed:
# cd ~/outer-haven-hub/backend && .venv/bin/pip install -r requirements.txt
# sudo systemctl restart outer-haven-hub
```

Confirm: `curl -s http://127.0.0.1:8090/api/dashboard | head` and open `#hub` on the panel.

## 6. Offline update (Pi cannot reach GitHub)

When `git fetch` on the Pi fails with `Could not resolve host: github.com`, push files from a laptop that can reach both GitHub and the Pi (e.g. `192.168.1.201`).

### A. Laptop: fetch PR branch + rsync frontend

```bash
# on laptop
cd ~/src   # or wherever you keep clones
git clone https://github.com/tenkejj/outer-haven-hub.git   # skip if already cloned
cd outer-haven-hub
git fetch origin
git checkout cursor/command-tower-hub-0813
git pull --ff-only origin cursor/command-tower-hub-0813

# whole frontend (HTML/CSS/JS + fonts) → Pi
rsync -av --delete \
  ./frontend/ \
  pi@192.168.1.201:~/outer-haven-hub/frontend/
```

`--delete` removes obsolete fonts (e.g. old B612) that the PR dropped. Omit it if you prefer a merge-only copy.

### B. On the Pi: restart hub + bust kiosk cache

```bash
# SSH from laptop, or on the panel console:
ssh pi@192.168.1.201
sudo systemctl restart outer-haven-hub
# Chromium kiosk often keeps old CSS — restart the kiosk session / Chromium
# (exact command depends on how you startx; e.g. killall chromium && …)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8090/
# expect 200; open #hub and hard-refresh if needed
```

### C. Optional: why GitHub DNS fails on the Pi

```bash
# on Pi
ping -c 2 8.8.8.8          # IP works? → network OK, DNS broken
ping -c 2 github.com       # fails if resolvers broken
cat /etc/resolv.conf
resolvectl status 2>/dev/null || true
# fix is usually: set a working DNS (router, 1.1.1.1 / 8.8.8.8) in
# /etc/systemd/resolved.conf or dhcpcd / NetworkManager, then:
# sudo systemctl restart systemd-resolved
```

Until DNS works, prefer the laptop→Pi rsync path above for frontend rollouts.
