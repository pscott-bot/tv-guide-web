# TV Guide (web)

A TV guide for Irish and UK channels in the browser: a grid of your channels over the next week,
programme details, **Remind me** (a browser notification 5 minutes before, while the page is open),
and **Add to Google Calendar**. Choices are saved in the browser.

Plain HTML, CSS and JavaScript with no build step. Listings come from the open-source
[Freeview-EPG](https://github.com/dp247/Freeview-EPG) XMLTV feed and are downloaded by the browser
each time the page opens; nothing is stored in this repository.

Run locally: `python3 -m http.server` and open http://localhost:8000.
