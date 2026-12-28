# TV Web

The TV site is published at https://arsenaltunyan.github.io/TV/. It shows four recent translated videos from each Mat Armstrong channel. The **Ранее** button loads older translated videos, up to two additional videos per channel while the site's audio stays within its size budget.

GitHub Actions refreshes the site every day and after changes to `main`. The workflow reads the `APIFY_TOKEN` repository secret, gets source audio through the [t2solutions Apify actor](https://apify.com/t2solutions/youtube-mp3-downloader/api), sends it to the translation service, and deploys `docs/` to GitHub Pages. The `site` branch stores the published MP3 files so later runs reuse them. Audio, catalog JSON, and the token are not stored in `main`.

The workflow can also be started from **Actions → Update translated videos → Run workflow**. Successful runs appear in the Actions tab. Source audio is fetched by Apify; the TV still streams the original video from YouTube. The Apify actor charges for delivered audio.
