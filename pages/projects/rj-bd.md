---
title: RJ-BD
display: Rio Beach Water Quality
description: Daily beach water quality for Rio de Janeiro and Niterói
plum: true
---

![Screenshot of bbo.do/rj-bd 21.05.2026](../../src/assets/images/projects/bbo.do_rj-bd-2026-05-21.png)

## About

A minimal website that shows the water quality of the beaches of Rio de Janeiro and Niterói. It updates daily from the PDF bulletins and the public Power BI dashboard of INEA (Instituto Estadual do Ambiente).

Beach classifications:

- **Própria** (Suitable) - Green
- **Imprópria** (Not suitable) - Red
- **Atenção** (Monitoring points disagree) - Yellow
- **Desconhecido** (Unknown) - Gray, hidden by default

Try it at [bbo.do/rj-bd](https://bbo.do/rj-bd).

## How It Works

Every day, a script downloads the newest INEA bulletins, queries the INEA Power BI dashboard, merges the sources per beach (the newest data wins), validates the result and deploys it to GitHub Pages. INEA blocks connections from outside Brazil, so the PDF part runs on a machine in Brazil, and a GitHub Actions run refreshes the Power BI data. A beach keeps its last known status and date when a source stops publishing.

The newer statewide bulletin holds only map images. The parser finds the green and red pins in these images and matches them to the official coordinates of the INEA monitoring points.

The site shows an interactive map with color-coded markers and a sortable beach list. Click legend items to filter categories. Sub-50KB bundle, vanilla JavaScript.

## Coverage

37 beaches: 23 in Rio de Janeiro and 14 in Niterói.

## Technical Details

Built with vanilla JavaScript and Leaflet.js. Python for PDF parsing. Design inspired by US Graphics. Mobile-responsive with map on top (45vh) and scrollable grid below (55vh) on small screens.

Offline support via a service worker. See `docs/inea-data-sources.md` in the repository for the INEA sources and the reverse-engineered Power BI API.

The source code is available on GitHub:

- https://github.com/bodobraegger/rj-bd
