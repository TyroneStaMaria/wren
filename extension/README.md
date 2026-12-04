# Wren Connector

Save research papers from Chrome as PDFs with automatic metadata parsing into your Wren library.

## Set up the extension

1. Start Wren from this checkout or open a Wren app built from it.
2. In Wren, open **Settings → Connector** and select **Enable Connector Server**.
3. Note the port and click **Copy connector token**.
4. In Chrome, go to `chrome://extensions` and turn on **Developer mode**.
5. Click **Load unpacked** and select this `extension` folder (if already loaded, click **Reload** after updates).
6. Open **Wren Connector** from the Extensions menu. Enter the Wren port and paste the token into the connection settings. Save the settings.

## Save a paper as PDF

1. Open a PDF tab or a paper landing page (e.g., arXiv, OpenReview, bioRxiv, ACL Anthology, Nature, Springer, IEEE, ACM, PubMed Central, or any page with a PDF).
2. Open **Wren Connector**. It automatically finds and downloads the PDF using your browser session (so institutional access works), parses the paper's metadata (from embedded PDF Info/XMP, first-page text, DOI, arXiv, and OpenAlex), and previews the title, authors, venue, year, and DOI.
3. Review or edit the title and select a collection if needed.
4. Click **Save PDF to Wren**. Wren stores the PDF in your library, queues full-text extraction/indexing (and AI metadata extraction if enabled), and deduplicates by PDF hash, DOI, or URL.
5. Click **Open PDF in Wren** to open the saved paper directly in Wren. (Requires a bundled Wren app that registers the `wren://` URL scheme.)

If a publisher blocks direct background fetches (for example, behind Cloudflare or inside Google Scholar PDF Reader), click **Download & Save PDF**, or click the PDF viewer's own **Download (↓)** button — Wren Connector automatically detects the newly downloaded PDF from Chrome — or click **Attach PDF** to choose a local PDF file.
