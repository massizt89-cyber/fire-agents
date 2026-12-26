# FIRE AGENTS

Command three fire crews against a wind-driven forest fire. Read the compass
and forecast, cut firebreaks ahead of the front, spray hotspots with limited
water, refill at the river or village hydrant, and pull crews back before the
heat drops them. The wind can turn without warning, carrying the fire toward
the village at the east edge of the map.

You win when the fire is out and the village still stands. You lose if every
house burns or every crew falls.

## Play

Open `index.html` in a desktop browser — it is a single self-contained file
(Three.js and the AI textures are embedded), no build step, no network, no
account. Sound starts after your first click; use the Sound button to mute.

- Select a crew with a click or keys **1 / 2 / 3**, then click the ground to move.
- **B** — firebreak: drag a line ahead of the flames and the crew will cut it.
- **S** — spray: click a fire. Tanks are limited; refill at the river (west)
  or the village hydrant (blue circle).
- **R** — retreat. Right-drag / WASD moves the camera.

In-game text is in English, with contextual tips teaching each system when it
first matters. Version 10.3.

## Source

`js/game.js` is the game source; `vendor/three.min.js` is Three.js r128
(Copyright 2010-2021 Three.js Authors, MIT License, header retained in the
file). The playable `index.html` inlines both plus the three AI-generated
textures as data URIs so it runs anywhere as one file.

Also published on OpenGame: https://opengame.io/g/urhnzapex2
