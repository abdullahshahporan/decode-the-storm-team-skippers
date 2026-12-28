# Video script, about 4 minutes

Every number below comes from the recorded runs in `evidence/`. Speak it in your own voice or show it as captions. No AI voice. Change the wording freely, but do not change the numbers. If `candidate.py` changes, export the replays again and check every tick here.

Rubric: strategy 35%, replay walkthrough 30%, unseen maps and edge cases 20%, clarity and honest limits 15%.

**Setup:** `py desk/serve.py`, browser full screen at 1920x1080, one test recording to check the sound.

## 0:00 to 1:05, the question and the strategy

| Time | On screen | Say |
|---|---|---|
| 0:00 | Mission, Gale Corridor (skippers), tick 91, follow D06_S | "This Scout has 46 battery, a critical parcel, and a storm right next to it. Can it deliver and still reach a dock?" Pause two seconds. |
| 0:12 | Overview, tick 0 | "We have 240 ticks and more orders than we can serve. The starter bot flies out without checking the way back. On this map it loses 8 of 9 drones." |
| 0:28 | Fleet tab: 6 Scouts, 5 Runners | "We draft only Scouts and Runners. That was not our first idea. Heavy-only parcels are most of what we miss, so we expected to need Heavies. We tested several mixes. Two Heavies lowered the average by about 10 to 16 points, because a Heavy is slow and spends too long on each trip." |
| 0:48 | Play from tick 0 at 2x | "Each drone keeps a full route: load, drops in order, charging and a final dock. Every tick we simulate wind drift, storm drain and no-fly zones with the engine's own rules, then try to improve the routes. We rank by the points an order is worth when it really arrives, minus the time and energy it costs." |

## 1:05 to 2:25, one decision, start to finish

| Time | On screen | Say |
|---|---|---|
| 1:05 | Gale Corridor, tick 91, D06_S selected | "Back to our Scout. Order O059 is critical, 3.4 kilos, due at tick 112. The edge of the storm is less than 5 units away. The direct route enters it, and flying in a storm costs 2.4 times the energy." |
| 1:20 | Step 92 to 99 | "So the controller takes a small detour along the edge. It stays outside the storm the whole way, then flies south." |
| 1:35 | Tick 100 | "Delivered at tick 100, twelve ticks early, with about 23 battery left." |
| 1:45 | Step to 105 | "The planner chose Cape Point as the dock, not the hub it came from. It lands at tick 105 with 10 battery. So yes, it makes it, and the plan already included that landing before take-off." |
| 2:00 | Compare: starter against skippers, final tick | "Same map, same engine. The starter ends at 176.90 with 8 crashes. Ours ends at 678.29 with none: 105 deliveries instead of 26." |

## 2:25 to 3:20, other conditions

| Time | On screen | Say |
|---|---|---|
| 2:25 | Cold Chain Surge, tick 88 to 95 | "Here Metro Central loses power from tick 90 to 135. It is announced 15 ticks before. Our drones charge at the other two hubs, and we still deliver 24 orders during the outage. The starter delivers 6." |
| 2:50 | Plan page or a table of the four scores | "Our public scores are 699, 678, 709 and 607. Frontier Relay is our weakest map: many drops lie far from their own hub." |
| 3:05 | `evidence/final/bench.log` | "There is no map name in our code. We built 32 practice maps with the real engine and kept 12 of them out of tuning. On those 12 the set score is 610, against 129 for the starter. They are our own maps, so this does not predict the private score." |

## 3:20 to 4:00, limits and credit

| Time | On screen | Say |
|---|---|---|
| 3:20 | `evidence/final/check.log`, last lines | "The official check passes. Each public map uses under 6 of the 30 allowed CPU seconds." |
| 3:30 | Any missed heavy order | "What we do not do: parcels above 7.5 kilos are never delivered. We do not hand parcels between drones. The planner does not book charging pads in advance. In 244 harder stress maps, one drone still crashed, in wind far stronger than on the public maps." |
| 3:45 | Team name | "We used AI assistance (Claude) for planning, code, tests and this replay desk. We checked: ..." Finish with what the team really checked. |

## Before you upload

- [ ] 3 to 5 minutes long, text readable, voice clear, no AI voice
- [ ] No private window, email or notification visible
- [ ] File type and size match the official announcement
- [ ] Scores spoken equal the scores on screen
- [ ] Watched once from start to end
