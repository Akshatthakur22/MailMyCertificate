# Launch drafts

Before posting:
1. Record the demo GIF (docs/demo.gif) and swap it into the README. People click through from these posts, and the GIF is what earns the star.
2. Create the good-first-issues so the repo doesn't look empty.
3. Fill in the [brackets] with real numbers from your analytics. Don't round up.
4. Post one channel per day, not all at once, and reply to every comment for the first 3–4 hours.

---

## Show HN

**Title** (80 chars max):
Show HN: Open-source bulk certificate generator – PDFs are rendered in the browser

**Link:** https://github.com/akshatthakur22/MailMyCertficate

**First comment** (post immediately after submitting):

Hi HN, I built this after watching friends who organise hackathons and college workshops spend an evening pasting names into Canva, exporting PDFs one by one and attaching them to emails one at a time.

How it works: you upload a JPG/PNG certificate design and a CSV (or a Google Sheet), drag fields like {{Name}} onto the design, and it generates one PDF per row. You can download a ZIP, or connect Gmail and send each person their own certificate.

A few technical choices that might be interesting:

- PDF generation is fully client-side: pdf-lib + fontkit in a Web Worker, processed in chunks so 400 certificates don't freeze the tab. Progress is checkpointed to IndexedDB (Dexie), so a refresh mid-batch resumes instead of starting over.
- The participant list never touches a server unless you choose to email. Sending goes through a small Flask API on Vercel using your own Gmail with the gmail.send scope only. OAuth tokens live encrypted inside a signed session cookie, with no server-side token store.
- Non-Latin fonts (Devanagari, Arabic) work because fonts are embedded per document rather than relying on the 14 standard PDF fonts.

About [N] people have used it over the last few months, mostly teachers and event organisers. It's MIT licensed and self-hostable on Vercel.

Things I'd love feedback on: the editor UX, and whether a Docker image would make self-hosting realistic for schools/NGOs.

---

## Reddit: r/opensource (also fits r/SideProject)

**Title:** I built a free, open-source tool to generate and email certificates in bulk, and everything runs in your browser

**Body:**

If you've ever organised a hackathon, workshop or webinar, you know the last chore: making 200 certificates and emailing them one by one.

MailMyCertificate does it in a few minutes:
1. Upload your certificate design (PNG/JPG, e.g. from Canva)
2. Upload a CSV or paste a Google Sheets link
3. Drag the Name/Event fields onto the design
4. Generate all PDFs → download a ZIP or send via your own Gmail

PDFs are generated client-side (pdf-lib in a Web Worker) and participant data stays in IndexedDB on your device. No signup, no per-certificate pricing.

- Live: https://mailmycertificate.tech
- Code (MIT): https://github.com/akshatthakur22/MailMyCertficate

There are a few `good first issue`s open if anyone wants an easy first contribution (Excel upload, CSV duplicate warnings, Jest setup). Feedback very welcome.

---

## Reddit: r/nextjs / r/reactjs (technical angle; lead with the engineering, not the product)

**Title:** Generating 400 PDFs client-side in Next.js without freezing the tab: Web Worker + pdf-lib + IndexedDB checkpointing

**Body:** 3–4 short paragraphs on the worker setup, chunking, transferring Uint8Arrays, resuming from Dexie after refresh, and the font embedding gotchas you hit with fontkit. End with the repo link. Code snippets do better than screenshots here.

---

## dev.to / Hashnode article

**Title:** How I generate hundreds of PDFs in the browser with pdf-lib and a Web Worker

**Outline:**
1. The problem (certificate chores), in one paragraph
2. Why client-side: privacy, zero server cost
3. Worker architecture diagram + the chunking loop
4. Persisting progress in IndexedDB so refreshes don't lose work
5. Fonts: embedding Devanagari/Arabic with fontkit
6. Memory limits: when a ZIP of 400 PDFs gets big
7. Repo link + "contributions welcome" with 2–3 issue links

Cross-post to Hashnode and your LinkedIn as an article.

---

## Hackathon / college tech community post (LinkedIn, Discord, WhatsApp groups)

Organising a hackathon or tech fest? 🎓

I built a free, open-source tool that turns your certificate design + participant sheet into personalised PDFs and emails them from your own Gmail. No signup, and participant data stays in your browser.

Used by [N] organisers so far. Try it: https://mailmycertificate.tech
It's open source, so if it helps your event, a ⭐ on GitHub helps other organisers find it: https://github.com/akshatthakur22/MailMyCertficate

**Where to share:** MLH / Devfolio organiser communities, GDG and GDSC chapter leads, college coding club Discords. These organisers use the tool *and* have GitHub accounts.

---

## Directories and lists to submit to

| Where | Notes |
|---|---|
| openalternative.co | Submit as an open-source alternative to Certifier / Canva certificates |
| Product Hunt | One launch; schedule for a Tuesday–Thursday |
| awesome-nextjs (GitHub) | PR under "Apps" |
| awesome-selfhosted | Only after the Docker image exists (they require easy self-hosting) |
| goodfirstissue.dev / up-for-grabs.net | After the good-first-issues are created |
| AlternativeTo | List as alternative to Certifier, Sertifier, Certifyem |

## What not to do
- Don't buy stars or do star-for-star exchanges. GitHub purges fake stars and can flag the account.
- Don't post the same text to 10 subreddits on the same day; that gets flagged as spam.
- Don't ask people to upvote your HN post (HN penalises voting rings).
