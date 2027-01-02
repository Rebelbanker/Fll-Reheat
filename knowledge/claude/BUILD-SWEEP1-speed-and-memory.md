# Build sweep1: speed and memory sweep (2027-01-02)
Asked for by Alex: "Do all the Start Now items" (item 3). Installed after Alex chose "Yes, install". ADR-142.

Measured on the M2 Max, old against new, before the Three.js upgrade:
| View | Pictures on the chip, MB | Browser, MB |
|---|---|---|
| Low, cockpit | 1252 to 855 | 403 to 322 |
| Low, town by day | 1083 to 776 | 611 to 489 |
| High, cockpit | 1939 to 1925 | 467 to 407 |
| High, town by day | 1863 to 1850 | 723 to 631 |

Speed is unchanged: High street at night about 20 ms, town at night about 27 to 28 ms, Low 5 to 7 ms.
Hiding one part at a time over a town on High: the ground costs 12 to 14 of about 25 ms; lamps, light pools and night lights nothing measurable; trees, buildings and ground cover about 1 ms each. The street view's figures were too noisy to use.
No visible difference in 11 picture pairs. Road flicker in motion was not checked.
Undo: shots/sweep1/mac/before-install holds the source files and the playable. `?smallpics=0` shows the full pictures on Low.
