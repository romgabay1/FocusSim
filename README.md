# FocusSim — online

The online version of **FocusSim**, the microphone-array planner of the AUDIO FOCUS
project: open **https://romgabay1.github.io/FocusSim/** (tested in Chrome; recent Edge, Firefox and Safari
should work too).

The simulation runs inside your browser (Python via [Pyodide](https://pyodide.org)),
so nothing is installed and nothing is sent anywhere. The first visit downloads about
30 MB; later visits use the browser's cache. *Save* keeps the simulation (setup and
results) in your browser, under *My simulations*; other people do not see it.
*My simulations › Save as a file…* downloads it as one file, and *Open a file…* loads
it again on any computer: that is how to send a simulation to a partner, or keep a
backup (clearing the browser's data removes the saves kept in it).

This repository is generated: every file here is rebuilt from the main project by
`tools/publish_site.py`, so changes made here are overwritten.
