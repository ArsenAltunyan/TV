# TV Web

The TV page is served from `docs/`. When the translation service requests source audio, `get-translation.mjs` starts the [t2solutions YouTube MP3 Downloader actor](https://apify.com/t2solutions/youtube-mp3-downloader/api), downloads its M4A output, and streams it to the translation service. The local machine does not download source audio from YouTube.

Set the Apify API token in the `APIFY_TOKEN` environment variable. Do not commit the token. On PowerShell:

```powershell
$env:APIFY_TOKEN = "your-token"
node get-translation.mjs VIDEO_ID
```

Replace `VIDEO_ID` with the 11-character YouTube video ID. Run `node serve.mjs` to open the site on a TV in the home network. The Apify actor charges for delivered audio; see its pricing page before requesting translations.
