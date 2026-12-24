# Changelog

このプロジェクトの主な変更を記録します。版数は [Semantic Versioning](https://semver.org/) に従います。
Notable changes to this project are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.1.0-rc.1] - 2026-12-24

### Changed
- **1.0.0 と `score` の値が変わります。`ranked` の順も変わりえます。** 適合スコア（`score`）の分子と分母の尺度をそろえました（[#26](https://github.com/code4history/Teiresias/issues/26)）。これまでは分母が地上の距離（m）、分子が候補の CRS の座標での残差で、縮尺係数が 1 から離れた CRS ほどスコアが大きく出ていました（EPSG:3857 は緯度 φ で 1/cos φ 倍。日本では 1.2〜1.4 倍）。今は、GCP のある領域での候補の CRS の縮尺係数 `k` で残差を割り、地上の距離に直してから分母で割ります（`score = (basicRmsMeters / k) / L_geo`）。縮尺係数が 1 に近い候補（平面直角座標系・UTM）のスコアはほぼ変わりません（`k` は `L_geo` と同じ地上の近似〔球〕に対する比で、楕円体との差 0.3% 以内が入ります。実測で盛岡 +0.16%）。EPSG:3857 のスコアは 1/cos φ 倍だけ小さくなり、地図と地上がちょうど相似なら 3857 と平面直角座標系のスコアがほぼ等しくなります。実地図（古地図のデモ 3 枚）の「平面直角座標系 ÷ 3857」は 0.77〜0.83 から 0.998〜1.014 になりました。`ranked[].rmsMeters` と `selected.rmsMeters` は、従来どおり候補の座標での残差です。`ranked` の順は score に従います。
- **`score` values differ from 1.0.0, and the order of `ranked` can change.** The scale of the numerator and the denominator of the fit score (`score`) are now the same ([#26](https://github.com/code4history/Teiresias/issues/26)). Until now the denominator was a distance on the ground (m) but the numerator was the residual in the coordinates of the candidate CRS, so the score came out larger for a CRS whose scale factor is far from 1 (EPSG:3857 stretches by 1/cos φ at latitude φ: 1.2 to 1.4 times in Japan). The residual is now divided by the scale factor `k` of the candidate CRS in the area of the GCPs, which brings it back to a distance on the ground, before it is divided by the denominator (`score = (basicRmsMeters / k) / L_geo`). The score of a candidate with a scale factor near 1 (the Japan Plane Rectangular CS, UTM) hardly changes (`k` is a ratio to the same ground approximation as `L_geo`, a sphere, so the difference from the ellipsoid, within 0.3 %, enters it; +0.16 % measured at Morioka). The score of EPSG:3857 becomes smaller by 1/cos φ, and when the map and the ground are exactly similar the scores of 3857 and of a plane rectangular CS are nearly equal. On real maps (3 maps of the old-map demo) the ratio "plane rectangular CS / 3857" changed from 0.77–0.83 to 0.998–1.014. `ranked[].rmsMeters` and `selected.rmsMeters` are unchanged: the residual in the coordinates of the candidate. The order of `ranked` follows the score.

### Added
- 変換の形の推奨 `recommendTransformSetup`（推定結果の `score` から、world file だけ・三角網＋大域モデル・三角網＋扇形のどれを勧めるか。境の近くでは 2 つ）と、`recommendTransformSetupFromScore`・`shouldRecommendCrsSwitch`・閾値の定数 `TRANSFORM_SETUP_THRESHOLDS`・`CRS_SWITCH_MAX_RATIO`。あわせて型 `RecommendOptions`・`RecommendationReason`・`TransformRecommendation`・`TransformSetup` を export します。閾値は仮の値で、minor の版でも変えることがあります（今の値は `TRANSFORM_SETUP_THRESHOLDS` が `worldFileOnly: 0.005`〔境の近く 0.003〜0.008〕・`fan: 0.035`〔境の近く 0.03〜0.04〕、`CRS_SWITCH_MAX_RATIO` が 0.95）。
- Transform-setup recommendation `recommendTransformSetup` (from the `score` of the estimation, which of world file only, triangulation + global model, or triangulation + fan to recommend; two near a border), together with `recommendTransformSetupFromScore`, `shouldRecommendCrsSwitch` and the threshold constants `TRANSFORM_SETUP_THRESHOLDS` and `CRS_SWITCH_MAX_RATIO`. The types `RecommendOptions`, `RecommendationReason`, `TransformRecommendation` and `TransformSetup` are exported as well. The thresholds are provisional and may change even in a minor release (currently `TRANSFORM_SETUP_THRESHOLDS` is `worldFileOnly: 0.005` [border band 0.003–0.008] and `fan: 0.035` [border band 0.03–0.04], and `CRS_SWITCH_MAX_RATIO` is 0.95).

### Demo
- 推定結果の `score` に基づき、デモに変換の形（world file のみ・三角網＋大域モデル・三角網＋扇形）の推奨を表示する。境界付近では候補を 2 つ並べる。閾値は仮の値。
- Show a transform-setup recommendation in the demo from the estimation `score` (world file only, triangulation + global model, or triangulation + fan). Near a boundary, show two choices. Thresholds are provisional.
- デモの識別力の比を `rmsMeters` でなく `score` で取るようにしました。順位は score で決まるので、縮尺係数の違う候補（EPSG:3857 など）を混ぜると、比と順位の物差しが食い違っていました。`rmsMeters` は従来どおり候補の座標での残差です。あわせて、README の「相似の地図なら 3857 と平面直角座標系の score の差は 0.3% 以内」「球の近似と楕円体の差は 0.3% 以内」を、確かめた範囲の実測（どの地図・何点で確かめたか）に直しました（一様な倍率の差は `k` の補正で消えますが、投影の曲がりや方向による縮尺の差は残ります）。
- The discrimination ratio of the demo is now taken from `score`, not from `rmsMeters`. The order follows the score, so mixing candidates with a different scale factor (such as EPSG:3857) made the ratio and the order use different yardsticks. `rmsMeters` is unchanged: the residual in the coordinates of the candidate. In the README, "for a similar map the score difference of 3857 and of a plane rectangular CS is within 0.3 %" and "the difference of the spherical approximation and of the ellipsoid is within 0.3 %" were rewritten as the measurements over the range that was checked (which maps, how many points), because the correction by `k` removes a uniform difference of scale but the curvature of the projection and a scale difference between directions remain.
- デモの説明文から、正規化なし（`chirality: 'direct-only'`）で反射した GCP を当てると「真値が上位から落ちる」という記述を除きました。反射した GCP の当てはまりは崩れ、地上の距離で測ると候補どうしが同じ当てはまりになります。以前の「落ちる」順位は、候補の縮尺係数の差（相対 2e-4）が順位を決めていたものです。識別力の札が「潰れている」ことは変わりません。
- In the demo text, the statement that "the true CRS falls from the top" when reflected GCPs are fitted without normalization (`chirality: 'direct-only'`) was removed. The fit of reflected GCPs breaks down, and measured as distances on the ground the candidates fit equally badly. The earlier "falling" order was decided by the difference of the scale factors of the candidates (2e-4 relative). The label of the discrimination still says "collapsed".
- デモの逆変換で PROJ が通信しないようにしました（パッケージの中身は変わりません）。
- The demo's inverse transform no longer lets PROJ use the network (the package contents are unchanged).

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
