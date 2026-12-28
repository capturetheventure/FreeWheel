# Security

## Reporting a problem

Please report it privately: on GitHub, open the repository's **Security** tab and choose
[**Report a vulnerability**](https://github.com/capturetheventure/FreeWheel/security/advisories/new).
Don't open a public issue for it. FreeWheel is a spare-time project, so an answer may take
some days. Fixes go into the newest version only.

## What FreeWheel exposes

FreeWheel runs on your computer and has no server elsewhere. It has no accounts and stores no
passwords. What matters is who can reach the *bridge*, the program that controls the
trainer and keeps your rides.

- **It listens on this computer only** (`127.0.0.1:8765`), unless you start it with another
  `--host`. There is no password: with `--host 0.0.0.0`, any program in your network can
  control the trainer and read, add and delete rides, routes and riders. Only do that in a
  network you trust. The bridge warns about it when it starts.
- **Websites can't connect.** A browser lets any page open a WebSocket to your own
  computer, so the bridge checks where the page comes from (the `Origin` header) and refuses
  all but pages from this computer. `--allow-origin` adds one address, and with it every page
  of that site.
- **A link can't quietly send you to somebody else's bridge.** The page can be told to use
  another one (`?bridge=` in the address). If that isn't on your computer or in your home
  network, it asks before your name, figures and rides go there.
- **Programs on your computer are trusted.** They could read your files anyway.
- **Files you add** (GPX, `.zwo`) are limited in size and parsed without document type
  declarations, where XML keeps its dangerous features. Their names are never used as
  paths.
- **The remote:** the bridge looks for the BikeControl app in the local network by mDNS and
  connects to whatever answers as one. That protocol has no passwords either. All such a
  device could do is press the ride's buttons. `--remote off` turns it off.

[bridge/README.md](bridge/README.md#who-can-connect) has the details.
