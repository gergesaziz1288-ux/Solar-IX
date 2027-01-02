/* ============================================================================
   SOLAR IX — data layer (single source of truth)
   ----------------------------------------------------------------------------
   This file is the only place numbers live. Edit it, reload the page, and every
   chart, table and dashboard figure updates. The API server (server.mjs) reads
   this same file, so the browser and the endpoint never disagree.

   Provenance tags used throughout:
     "measured"  real readings the team took (cleaning and power trials)
     "sample"    placeholder shape only — replace with the model output
   Every block carries its own tag and the page prints it next to the numbers.
   ========================================================================= */

window.SOLARIX_DATA = {
  meta: {
    project: "SOLAR IX",
    version: "1.0",
    updated: "2026-12-22",
    panel: "Mono-crystalline test panel, 1.6 m²",
    location: "Elminya, Egypt"
  },

  /* ---- Measured cleaning trials -------------------------------------------
     Five dry passes on the same panel. Soiling is the share of the panel
     surface the vision model classified as dust-covered, read before and
     after each pass. */
  soilingTrials: [
    { trial: 1, before: 47.5, after: 11.0 },
    { trial: 2, before: 40.0, after: 9.5 },
    { trial: 3, before: 47.5, after: 13.0 },
    { trial: 4, before: 40.0, after: 6.0 },
    { trial: 5, before: 28.0, after: 4.0 }
  ],

  /* ---- Measured power trials ----------------------------------------------
     Panel DC output in watts, read before and after each of six passes. */
  powerTrials: [
    { trial: 1, before: 10.5, after: 17.8 },
    { trial: 2, before: 12.0, after: 18.1 },
    { trial: 3, before: 10.5, after: 17.4 },
    { trial: 4, before: 12.0, after: 18.8 },
    { trial: 5, before: 14.4, after: 19.2 },
    { trial: 6, before: 11.9, after: 18.3 }
  ],

  /* ---- Remaining useful life ----------------------------------------------
     From the team's lifespan model: years of service left before and after
     the cleaning regime. The poster's Methodology section says +8.3 years;
     its Table 2 and equation give 26.3 -> 33.6 = +7.3. The table figure is
     used here. Change these two numbers once the team settles it. */
  rul: { beforeYears: 26.3, afterYears: 33.6 },

  /* ---- Hardware ------------------------------------------------------------ */
  components: [
    { key: "arduino", name: "Arduino UNO", img: "assets/img/comp-arduino.jpg" },
    { key: "webcam", name: "USB webcam", img: "assets/img/comp-webcam.jpg" },
    { key: "tt", name: "TT gear motors ×4", img: "assets/img/comp-tt.jpg" },
    { key: "driver", name: "Motor driver", img: "assets/img/comp-driver.jpg" },
    { key: "relay", name: "Relay module", img: "assets/img/comp-relay.jpg" },
    { key: "regulator", name: "Voltage regulator", img: "assets/img/comp-regulator.jpg" },
    { key: "brush", name: "Microfiber roller", img: "assets/img/comp-roller.jpg" },
    { key: "wheels", name: "Silicone wheels", img: "assets/img/comp-wheel.jpg" },
    { key: "fans", name: "Cooling fan", img: "assets/img/comp-fan.jpg" },
    { key: "ir", name: "IR sensors", img: "assets/img/comp-ir.jpg" }
  ],

  /* ---- Recorded runs shown on the dashboard -------------------------------
     Soiling values are the real measured trial readings. The crack maps and
     health scores are SAMPLE data: the shape the dashboard expects, not yet
     readings from the team's models. Each run says which is which. */
  runs: [
    {
      id: "run-2026-12-14-0912",
      ts: "2026-12-14T09:12:00+02:00",
      panel: "B-02",
      area: 1.6,
      durationS: 128,
      soilingBefore: 40.0,
      soilingAfter: 6.0,
      soilingProvenance: "measured",
      trialRef: 4,
      health: 84,
      rulYears: 32.1,
      inspectionProvenance: "sample",
      cracks: [
        { id: "C-1", type: "microcrack", x: 34, y: 46, lengthMm: 41, angle: 18, severity: "low" },
        { id: "C-2", type: "branch", x: 71, y: 68, lengthMm: 76, angle: -32, severity: "medium" }
      ]
    },
    {
      id: "run-2026-12-14-1140",
      ts: "2026-12-14T11:40:00+02:00",
      panel: "B-03",
      area: 1.6,
      durationS: 141,
      soilingBefore: 47.5,
      soilingAfter: 13.0,
      soilingProvenance: "measured",
      trialRef: 3,
      health: 91,
      rulYears: 34.4,
      inspectionProvenance: "sample",
      cracks: []
    },
    {
      id: "run-2026-12-15-0805",
      ts: "2026-12-15T08:05:00+02:00",
      panel: "C-01",
      area: 1.6,
      durationS: 96,
      soilingBefore: 28.0,
      soilingAfter: 4.0,
      soilingProvenance: "measured",
      trialRef: 5,
      health: 71,
      rulYears: 26.9,
      inspectionProvenance: "sample",
      cracks: [
        { id: "C-3", type: "microcrack", x: 22, y: 24, lengthMm: 33, angle: 64, severity: "low" },
        { id: "C-4", type: "branch", x: 58, y: 39, lengthMm: 96, angle: 12, severity: "high" },
        { id: "C-5", type: "microcrack", x: 83, y: 77, lengthMm: 27, angle: -48, severity: "low" }
      ]
    },
    {
      id: "run-2026-12-15-1022",
      ts: "2026-12-15T10:22:00+02:00",
      panel: "C-02",
      area: 1.6,
      durationS: 133,
      soilingBefore: 47.5,
      soilingAfter: 11.0,
      soilingProvenance: "measured",
      trialRef: 1,
      health: 88,
      rulYears: 31.6,
      inspectionProvenance: "sample",
      cracks: [
        { id: "C-6", type: "microcrack", x: 47, y: 58, lengthMm: 52, angle: 6, severity: "medium" }
      ]
    }
  ],

  /* Runs the demo button can post, in the exact shape the API accepts. */
  demoQueue: [
    {
      id: "run-demo-1",
      ts: "2026-12-22T17:20:00+02:00",
      panel: "D-01",
      area: 1.6,
      durationS: 119,
      soilingBefore: 47.5,
      soilingAfter: 9.5,
      soilingProvenance: "measured",
      trialRef: 2,
      health: 79,
      rulYears: 29.4,
      inspectionProvenance: "sample",
      cracks: [
        { id: "C-7", type: "branch", x: 63, y: 31, lengthMm: 88, angle: -14, severity: "high" },
        { id: "C-8", type: "microcrack", x: 29, y: 72, lengthMm: 36, angle: 41, severity: "low" }
      ]
    }
  ]
};
