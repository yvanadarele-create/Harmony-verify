# How Adam judges a picture

Two published classifiers score the decoded picture on this server, and their
scores are averaged. Sources, licences and checksums are in
`src/adam/detectors/pixel-model.ts`. The weights are downloaded at build time.

## Measured on 30 December 2026

1,150 labelled pictures, each scored as it came and again as a re-shared copy
(1080 px, JPEG quality 75). Half set the cut-offs. The figures below are the
other half: 335 real and 251 AI pictures, two copies each.

| | said likely AI | said unclear | said probably not AI |
|---|---|---|---|
| Real pictures | 5.2% (wrong) | 18.7% | 76.1% |
| AI pictures | 81.3% | 12.9% | 5.8% (wrong) |
| AI, as they came | 86.9% | 9.6% | 3.6% (wrong) |
| AI, re-shared | 75.7% | 16.3% | 8.0% (wrong) |

Weak spots, over both halves (100 scores each): studio-style car photos were
wrongly called likely AI 19% of the time and Pokemon artwork 12%. Nano Banana
Pro pictures were missed 9% of the time.

## What these figures do not cover

- One set of pictures (labelled real "portraits") was left out because the
  pictures looked machine-generated on inspection. Every model tried flagged
  them. Leaving them out lowers the reported false alarm rate.
- The models' makers may have trained on some of these pictures, which would
  make the figures flattering.
- No medical images were tested. Do not rely on this for scans or X-rays.
- New generators appear all the time, so repeat this when models change.

## Repeating it

Name pictures `<ai|real>__<source>__<id>.<ext>` and run
`node --experimental-strip-types scripts/measure-pixels.ts <dir>` from `apps/api`.
The set used came from Robo531's and julienlucas's public datasets on Hugging
Face; the pictures are not kept in this repository.
