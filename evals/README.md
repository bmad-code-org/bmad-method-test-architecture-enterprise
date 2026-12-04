# TEA skills in bmad-eval

These cases exercise the installed skill entry points in a clean workspace.
The fixtures model a project with TEA already set up. The runner stages the skill,
its declared companion skills and the files each case names.
Use the rubric to grade the resulting artifact or transcript.

Run from the repository root with [bmad-eval](https://github.com/bmad-code-org/BMAD-METHOD) installed and a working harness recorded in its customization.
Keep account connectors and web search disabled so a case uses the staged inputs.
For Codex, pass `--disable apps --disable plugins -c 'web_search="disabled"'` to `codex exec` in the harness command.

```sh
skill=bmad-tea-trace
uv run .agents/skills/bmad-eval/scripts/run_evals.py \
  --skill-path "skills/$skill" --cases "evals/$skill/cases.json" \
  --mode quality --runs 3 --output-dir .eval-results --label "$skill-quality"
```

To compare a change with the released skill, pass `--mode variant --variant-path <previous-skill-directory>` and grade the same assertions in both arms.
Use `--mode baseline` to compare with the bare model.
Keep the same harness and fixture versions for both sides.

The routing matrix stages all TEA descriptions and measures which skill a request loads.

```sh
uv run .agents/skills/bmad-eval/scripts/run_matrix.py \
  --skills skills --queries evals/suites/tea/trigger-matrix.json \
  --runs-per-query 3 --output-dir .eval-results
```

Each run writes its own directory under the gitignored `.eval-results/`.
Record evidence for each grade in `grading.json` beside the transcript and distinguish runtime errors from rubric failures.
The module record `bmod-tea` is staged for its shared knowledge and appears in the matrix as an unexpected route if it fires.
TEA's [native eval suites](../test/evals/suite-manifest.json) cover workflow behavior and have their own validation and replay.
