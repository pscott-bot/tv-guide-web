# TV Guide (web)

A TV guide for Irish and UK channels in the browser: a grid of your channels over the next week,
programme details, **Remind me** (a browser notification 5 minutes before, while the page is open),
and **Add to Google Calendar**. Search by title, or pick **Films**, **News** or **Documentaries** to
highlight them in the grid and open a side panel listing them for the whole week, with a tab for each day. Choices are saved in the browser.

Genres come from Sky's public schedule service (the same source the feed is built from), fetched
for your channels when the page opens. It's unofficial: if it stops answering, the genre buttons
find nothing and everything else keeps working.

Plain HTML, CSS and JavaScript with no build step. Listings come from the open-source
[Freeview-EPG](https://github.com/dp247/Freeview-EPG) XMLTV feed and are downloaded by the browser
each time the page opens; nothing is stored in this repository.

Run locally: `python3 -m http.server` and open http://localhost:8000.
