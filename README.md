# FocusSim — online

The online version of **FocusSim**, the microphone-array planner of the AUDIO FOCUS
project: open **https://romgabay1.github.io/FocusSim/** (tested in Chrome; recent Edge, Firefox and Safari
should work too).

The simulation runs inside your browser (Python via [Pyodide](https://pyodide.org)),
so nothing is installed and nothing is sent anywhere. The first visit downloads about
30 MB; later visits use the browser's cache. Scenarios saved with *Save as…* stay in
that browser: use *⋯ › Export JSON* / *Import* to pass them to someone else.

This repository is generated: every file here is rebuilt from the main project by
`tools/publish_site.py`, so changes made here are overwritten.
