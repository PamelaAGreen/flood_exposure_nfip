# CLAUDE.md
@rules/01-rules.md
@rules/02-web.md
## Environment
- When YOU execute a shell command (ogr2ogr, duckdb, python), run it as:
  mamba run -n <environment> <command>
  The environment is the one named in environment.yml, unless
  CLAUDE.local.md names another for this machine.
- Never add this prefix to code or commands written into files
  (scripts, YAML, notebooks, docs).
## Measurements
- Silver data is stored in silver_crs from configs/_aoi.yaml. For any
  area or distance, transform to measure_crs from the same file; never
  measure in silver_crs.
## Git
- Commit messages describe the change; never mention course weeks.
  No Co-Authored-By lines.