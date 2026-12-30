# WRF Zarr fixture

A small WRF store, written by the encoders of av-wrf and checked with zarr-python, so that the
tests need neither Python nor av-wrf.

```sh
../av-wrf/.venv/bin/python scripts/fixtures/wrf-zarr/generate.py --producer ../av-wrf
```

It comes from av-wrf commit `55a53ce10b3d5c7cf76eb32325a72ea9ef855f2b`. The grid is 5×3 with
three levels and two hours. The values differ along each axis, and inner chunks of 64×64
exercise the NaN padding.
