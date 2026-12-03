# Phone mode

Use LearnHarness from an iPhone or iPad with the same sessions, knowledge graph and progress as your Mac. Phone mode is built into the desktop app (Settings → Phone).

## How it works

- The desktop app's own server only answers its own window. Phone mode starts a second copy of the same server inside the app, on `127.0.0.1:47903`, over the same data folder.
- It publishes that server to your Tailscale network with `tailscale serve` (never `funnel`), at `https://<your-mac>.<your-tailnet>.ts.net`. Only devices signed in to your Tailscale account can open it. Nothing is put on the public internet.
- HTTPS is required. Over plain http, Safari has no `crypto.randomUUID`, and sending a message fails.
- Your choice is remembered. If phone mode is on, it comes back each time you open the app. The phone server stops when the app quits.

## Set up (once)

1. **Mac:** install Tailscale from <https://tailscale.com/download> and sign in.
2. **iPhone / iPad:** install Tailscale from the App Store and sign in with the **same** account.
3. **Turn on HTTPS for your tailnet:** in the admin console (<https://login.tailscale.com/admin/dns>), enable **MagicDNS** and **HTTPS Certificates**.
4. **LearnHarness on the Mac:** open Settings → Phone and press **Turn on**. The panel checks each step: Tailscale installed, Tailscale connected, HTTPS enabled, phone server running, link published. When every line has a tick, it shows the link and a QR code.
5. **Phone:** switch Tailscale on, then scan the QR code with the camera, or open the link in Safari. The first load can take a few seconds while the certificate is issued.
6. **Optional:** in Safari, Share → **Add to Home Screen**. This gives you an app icon that opens LearnHarness directly.

## Good to know

- The Mac must be awake with LearnHarness open. To keep it reachable with the lid closed or the screen off, stop the Mac from sleeping, for example System Settings → Battery → Options → "Prevent automatic sleeping when the display is off" while on power.
- Use one device per session at a time. Don't type in the same session on the Mac and the phone at once.
- iPhone allows only one VPN at a time. Turn other VPN apps, such as Surfshark, off while you use Tailscale.
- On the Mac, if the link stops loading after another VPN connects, quit and reopen Tailscale. A VPN can break Tailscale's connection even while it still shows as connected.
- **Turn off** removes the link from your tailnet and stops the phone server.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Tailscale isn't installed / connected" | Install it or sign in from the menu bar, then press Turn on again. |
| "HTTPS certificates aren't enabled" | Step 3 above. |
| "Port 47903 is already in use" | An older phone server started by hand is still running. Quit it, then try again. |
| The link doesn't load on the phone | Check that Tailscale is on, on the phone. Turn off other VPNs. On the Mac, quit and reopen Tailscale. |
| Sending a message fails on the phone | Make sure you opened the `https://` link, not an `http://` or IP address. |

For developers: the implementation is in `electron/phone-mode.cjs` (process and Tailscale control), the `lh:phone` IPC in `electron/main.cjs` (fixed ops: status, start, stop), `electron/preload.cjs` (`window.lh.phone`) and `components/settings/phone-section.tsx`. The phone server runs with `LH_ALLOWED_HOSTS` set to the Mac's tailnet names.
