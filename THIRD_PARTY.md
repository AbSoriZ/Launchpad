# Third-party software

The [MIT License](LICENSE) applies to Launchpad’s own code. Dependencies and bundled components retain their respective terms.

- The generated collaboration bundles have [server notices](lib/vendor/LICENSES.txt) and [browser notices](public/vendor/LICENSES.txt). The [JSON5 license](lib/vendor/json5-LICENSE.md) is distributed separately.
- Desktop builds compile the browser controller from Puppeteer Core and its dependencies. The build includes their licenses and embedded library credits in `Third-party-notices.txt` in the packaged application directory. See [the build code](tools/browser-driver.mjs).
- [package-lock.json](package-lock.json) records the development dependency versions. Keep existing source headers and license files when updating dependencies.
- Node.js, FFmpeg, ffprobe and the browser are installed separately. These applications have their own licenses. The optional Windows WebView2 SDK is excluded from the source repository and portable packages.
