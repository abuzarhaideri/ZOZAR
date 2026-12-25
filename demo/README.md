# ZO-ZAR interactive demo

This is a self-contained, static portfolio demo. It has no build step and does not connect to the app's API. Alarm, theme, challenge, and People interactions are previews; nothing is scheduled or sent.

## Preview locally

Open `index.html` in a browser, or serve this directory with any static file server.

## Publish on GitHub Pages

The repository includes a workflow that publishes this directory whenever `main` receives a change under `demo/`.

1. In the repository, open **Settings → Pages** and choose **GitHub Actions** as the build and deployment source.
2. Merge the demo and workflow into `main` (or run **Publish interactive demo** from the Actions tab).
3. After the workflow succeeds, GitHub Pages will show the public URL. For this repository it is expected to be `https://abuzarhaideri.github.io/ZOZAR/`.

The source project and the Android app's deployment remain independent of this static demo.
