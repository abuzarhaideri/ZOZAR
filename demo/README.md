# ZO-ZAR interactive demo

This is a self-contained, static portfolio demo. It has no build step and does not connect to the app's API. Alarm, theme, challenge, and People interactions are previews; nothing is scheduled or sent.

## Preview locally

Open `index.html` in a browser, or serve this directory with any static file server.

## Publishing

`.github/workflows/demo-pages.yml` publishes this folder to
https://abuzarhaideri.github.io/ZOZAR/ whenever `main` receives a change to it. It can also be
run by hand from the Actions tab.

The download button points at the newest GitHub release, so every release needs a file named
`zozar.apk`.
