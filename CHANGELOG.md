# Changelog

このプロジェクトの主な変更を記録します。版数は [Semantic Versioning](https://semver.org/) に従います。
Notable changes to this project are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-07

1.0.0-rc.2 と同じ内容の正式版です（版番号と、内部依存の指定を RC から正式版（^1.0.0・^1.0.0）へ戻したことだけが違います）。変更点は 1.0.0-rc.2 までの各項を参照してください。

The stable release with the same content as 1.0.0-rc.2 (only the version number and the internal dependency ranges changed). See the entries up to 1.0.0-rc.2 for the changes.

## [1.0.0-rc.2] - 2026-12-02

### Changed
- CRS の推定のデモを、正解と見比べられる形に作り直した。出題の CRS で日本の海岸線を描き、枠で切り出した範囲を地図の画像として GCP を置き（ドラッグで歪ませることもできる）、`estimateCrs` で推定する。候補の行を選ぶと、順位づけに使った相似の当てはめでその候補の結果を元の地図に重ね、GCP でのずれを数値と矢印で見せる。1 位はぴったり重なり、下位の候補や歪ませた入力では、ずれとして見える。パッケージの中身は変わらない (#28)
- The CRS estimation demo has been rebuilt so the result can be compared with the truth. It draws the Japanese coastline in a chosen CRS, cuts out a framed area as a map image to place GCPs on (they can be dragged to warp the map), and runs `estimateCrs`. Selecting a candidate overlays its result on the source map using the similarity fit that the ranking uses, and shows the offsets at the GCPs as numbers and arrows. The top candidate overlays exactly; lower candidates and warped input show visible offsets. The package contents are unchanged (#28)

## [1.0.0-rc.1] - 2026-11-26

### Added
- 初版。npm に `@c4h/teiresias` として公開します。主な API は `estimateCrs`（対応点と候補の CRS から、もっともよく当たる CRS とワールドファイルを推定する）と、その入出力の型（`CandidateCrs`・`CandidateTransformer`・`EstimateOptions`・`EstimationResult`・`EstimationFailure` ほか）です。全 export は README の公開 API の節にあります。候補と変換関数は `@c4h/atlas` の `listProjectedCrsFromProjWasm` と `createCandidateTransformer` で作れます。
- First release, published to npm as `@c4h/teiresias`. The main API is `estimateCrs` (estimates the CRS and world file that best fit the ground control points among the candidate CRSs) and the types of its input and output (`CandidateCrs`, `CandidateTransformer`, `EstimateOptions`, `EstimationResult`, `EstimationFailure` and others). Every export is listed in the Public API section of the README. The candidates and the transformer can be made with `listProjectedCrsFromProjWasm` and `createCandidateTransformer` of `@c4h/atlas`.
- 失敗の `message` は 500 文字で切った後、元の文面を保持しません（長い文面の失敗が多数あってもメモリが増え続けません）。
- A failure `message` no longer keeps the original text after it is cut to 500 characters (memory does not keep growing when many failures carry long texts).
- 既知の制約は README の「[既知の制限](./README.ja.md#既知の制限)」にあります。
- Known limitations are described in "[Known limitations](./README.md#known-limitations)" in the README.
