# Reference only: ARES curriculum compiler (do not run, do not import)

Source: https://github.com/markknit/cbe-generation-system `main` at `d201e611`, `scripts/curriculum/compiler.py` (MIT, `LICENSE`).

Lesson3 does not run Python. This copy is here so issue #515 can port the layouts of `write_guide` (Compact Teacher Guide) and `write_student_summary` (Student Summary Table), and the helpers they call (`attribution_footer`, `write_doc` patterns), to Node with the `docx` package. The data comes from Lesson3's stored bundle: `build()` shows how upstream's `module` maps to the R1 contract fields (`META`, `UNIT`, `LESSONS`, `SUMMARY_TABLE`).

Upstream's sample PDFs of both documents were the visual target. They were removed on 2026-12-28 because nothing uses them any more. A copy of the Student Summary Table stays in `app/tests/fixtures/companion-documents/` for `pdfIdentity.spec.ts`.

```
cf8b6f489a5c85b3870b2eafdc199d68bbfadde42433a7f6bad64421bc37a691  compiler.py
9c531a2a5774730eb2eea7fdaf5f4f36c7ae5bf31d5088b269c92f0f145193a5  LICENSE
```
