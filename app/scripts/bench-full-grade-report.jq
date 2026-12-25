def row($label; $value): "| \($label) | \($value) |";
def records: [split("\n")[] | fromjson? | objects];

def times($values):
  ($values | sort) as $ms | ($ms | length) as $n |
  if $n == 0 then "n/a (0 samples)" else
    (($ms[(($n - 1) / 2 | floor)] + $ms[($n / 2 | floor)]) / 2000) as $median |
    ($ms[($n * 0.95 | ceil) - 1] / 1000) as $p95 |
    "\($median) / \($p95) s (\($n) samples)"
  end;

def converter_failures:
  .[]
  | select(.msg == "prewarmDeckArtifacts failed" or .msg == "generateVersionArtifact failed")
  | .err.message // ""
  | select(startswith("PDF converter "));

def is_timeout:
  # Gotenberg returns 503 at its API deadline. Node's wrapper also says "timed out" for
  # network errors, so match the underlying exception after the URL.
  test("^PDF converter returned (408|503|504)\\b|: .*?(timeout|timed out|deadline exceeded)"; "i");

($prep | records) as $logs |
[$logs[] | select(.route == "prewarmDeckArtifacts")] as $jobs |
[$jobs[] | select(.outcome == "prepared" or .outcome == "cached") | .deckVersionId] as $prepared |
[$jobs[] | select(.outcome == "cache-full")] as $skipped |
[$jobs[] | select(.outcome == "failed")] as $failed |
[$logs | converter_failures] as $failures |
[$failures[] | select(is_timeout)] as $timeouts |
row("Decks prepared"; "\($prepared | unique | length) / \($lessons)"),
row("Deck jobs skipped for cache space / failed"; "\($skipped | length) / \($failed | length)"),
row("PowerPoint median / p95"; times([$jobs[] | select(.pptxReady) | .phases.pptx])),
row("PDF median / p95"; times([$jobs[] | select(.pdfReady) | .phases.pdf])),
row("Preparation jobs with Gotenberg failures / timeouts"; "\($failures | length) / \($timeouts | length)"),

[$manage | records[] | select(.route == "/manage" and .msg == "render timings")] as $runs |
if ($runs | length) != 3 then error("expected 3 Manage render timing records") else
  [$runs[].phases | to_entries[] | select(.key == "decks" or (.key | endswith(".versions")))]
  | group_by(.key)
  | map({read: .[0].key, values: map(.value)})
  | sort_by(.values | max) | reverse
  | .[]
  | row("Manage read \(.read)"; (.values | map(tostring + " ms") | join(", ")))
end
