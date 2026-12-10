# Data and asset provenance

The software starter code is newly authored for this project. The sample player/auction datasets, reference workbook and screenshots were provided by the user in this conversation and are included solely as development resources for this workspace.

The captured room is a simulated auction. Inclusion does not establish that the player pool, team assignments, prices or performance information are official, current, endorsed or licensed for public redistribution. The reference screenshots are not app assets; they are supplied for implementation guidance. Before publishing, distributing or monetizing a deployment, independently verify data rights and replace/refresh any data that cannot be redistributed.

The raw HAR recordings are intentionally excluded because they can expose session and telemetry identifiers, room/participant metadata and other incidental browser data.

Historical cricket evidence in `data/player-evidence.json` is derived offline from Cricsheet Open Data (`https://cricsheet.org/`, licensed under Creative Commons Attribution 4.0 International — `CC BY 4.0`). Public deployments using `data/player-evidence.json` must retain Cricsheet `CC BY 4.0` attribution and must not imply endorsement by Cricsheet, the IPL, or any franchise.

Player photographs are not bundled as pre-approved assets. The image-enrichment worker (`data/player-images/index.json`: 466 player rows, 405 candidates, 340 local WebP files) stores per-image source pages, exact license labels/URLs, creator/credit metadata and content hashes. Wikimedia Commons files are downloaded only when the reported license is in the worker's recognized reusable-license allowlist. Other search results remain unverified review candidates by default. A user/operator must verify exact licensing and attribution requirements before publishing or monetizing any photo.
