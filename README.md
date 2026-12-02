# Screen in Your Hand · Prototype v1

Group 4, Engineering Design. The lecture slide on every student's phone, with an anonymous **Slow down** button.

## What v1 does

| Who | Page | What they can do |
| --- | --- | --- |
| Student (phone) | `http://<laptop IP>:3000/` (scan the QR) | Join with no app and no name · see the live slide · zoom (pinch, double tap or + / −) · swipe or tap back up to 3 slides, then "Back to live" · read the caption under each slide · press **Slow down** and pick a reason (can't hear / can't read / too fast) · **Mark this moment** and open marked slides later |
| Lecturer (laptop) | `http://localhost:3000/lecturer?key=…` | Upload slide images · type a caption per slide · move slides (buttons or ← →) · see the class signal light · press **Done** · see "Recap these first" · before-class checklist |
| Room screen (projector) | `http://localhost:3000/screen` | Live slide full screen with the join QR code in the corner (click for full screen) |

### When does the lecturer's light turn on?

- Every second the server counts the different students who pressed Slow down in the last 60 s.
- The light turns on when that count reaches **max(3, 15 % of connected students)**, showing one instruction for the most common reason.
- It turns off when the lecturer presses **Done** or after 90 s, then rests for 2 minutes.
- A slide marked by at least 20 % of connected students is labelled **Recap first**.

## Run it

1. Install [Node.js](https://nodejs.org) 18 or newer.
2. In this folder: `npm install`, then `npm start`.
3. The window prints three links. Open the **lecturer** link on the laptop and the **room screen** link on the projector.
4. Laptop and phones must be on the same Wi-Fi (a phone hotspot works if campus Wi-Fi blocks devices from seeing each other).
5. Upload slides: in PowerPoint use File › Export › PNG, then "Upload slide images". Captions are typed per slide.

Optional settings: `PORT=4000 npm start` changes the port, `LECTURER_KEY=yourkey npm start` fixes the lecturer key.

If phones cannot open the student link, the laptop may have picked a virtual network adapter (VirtualBox, WSL, VPN). The server window lists the other addresses it found. Try one on a phone, then start with `HOST_IP=<that address> npm start` so the QR code uses it. (In PowerShell: `$env:HOST_IP="192.168.1.20"; npm start`.)

## Put it online (phones on any network)

Use this when campus Wi-Fi blocks phones from reaching the laptop, or for an online class.

1. In this folder: `npm install` (once), then `npm run online`.
2. Wait about 10 seconds for "Public link is ready". Students now join at a link like `https://some-words.trycloudflare.com/`. The QR code on the lecturer page and the room screen switches to this link by itself.
3. Phones can use any Wi-Fi or mobile data. In an online class, share the **room screen** on Zoom/Meet so people can scan the QR code from their own screen.
4. The link works only while this window stays open and the laptop has internet. Every time you run `npm run online` you get a new link.
5. If it prints "Could not open a public link", check the internet and run it again. Meanwhile the app still works on the same Wi-Fi with `npm start`.

The **Lecturer from phone** link lets someone control the lecture from their phone. Do not share it.

On a hosting service, set `PUBLIC_URL` (or use Render, which sets `RENDER_EXTERNAL_URL`) and run `npm start`.

## Test kit

`sample-slides/` holds an 8-slide fast RC-circuits mini lecture (some slides use small text on purpose, slide 6 is a 60-second exercise) and `captions.json` with a caption for each slide. Upload the eight PNGs, or copy the whole folder's contents into `slides/` before starting the server so the captions load too.

## What is real and what is faked in v1

- **Real:** QR join, live slide sync, zoom, swipe back, captions, Slow down with reason, lecturer light with threshold and cooldown, marked moments and recap list.
- **Faked:** captions are typed before class (no automatic speech-to-text), slides are uploaded as images (no live screen capture), video audio is not sent to phones.
