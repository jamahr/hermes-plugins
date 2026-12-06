# Screenshots

Every picture here is made from invented data: fake links on `127.0.0.1`, fake values, `example.com` hosts. None
comes from a real Hermes install. Text inside an image is not machine-checked; each image was inspected by eye
before it was kept.

Only `01` is used in the README. `02` to `04` are spare pictures for talks or a catalog listing.

Remake all four from the `secure-share/` folder. Both steps need a headless Chrome (`CHROME_BIN`, or a Playwright
`chrome-headless-shell` under `~/.cache/ms-playwright`) and the Python that runs Hermes.

```bash
# 1. raw captures: a throwaway HERMES_HOME, a loopback server, fake links. The server and Chrome are stopped at the end.
python3 tests/shoot.py tests/shots-out

# 2. frame them at 2000x1250 (headless Chrome, window 1000x625, device scale factor 2)
python3 tests/make_images.py
```

| File | Shows | Made by |
|---|---|---|
| `01-phone-ask-send-reveal.png` | The README hero. Phone width: ask for a key, send a password, reveal it once. | `shoot.py` captures `ask-secret-390-light`, `send-before-reveal-390-light`, `send-after-reveal-390-light`; `make_images.py` frames them. |
| `02-desktop-ask-secret.png` | Desktop width (1280): the same request page in a browser window. | `ask-secret-1280-light` |
| `03-cli-ask-list-send.png` | The command line: `ask`, `list`, `send --generate`, run against a throwaway home. Tokens are masked. | `make_images.py` runs `bin/secure-share` itself. |
| `04-phone-dark-mode.png` | Phone width in dark mode: ask, send, sent. | `ask-secret-390-dark`, `send-before-reveal-390-dark`, `success-390-dark` |
