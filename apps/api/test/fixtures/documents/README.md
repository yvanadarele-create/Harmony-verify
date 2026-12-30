# Real documents, not hand-made bytes

- `sample.docx` — produced by pandoc, so it is a genuine Word package with the
  real OOXML layout rather than a zip someone assembled to match the parser.
- `sample.pdf` — a real PDF with a content stream, readable by pdftotext.

Replace them by generating new ones with real tools. A fixture written by hand
to satisfy the parser tests the author's idea of the format, not the format.
