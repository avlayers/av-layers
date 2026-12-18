"""Perdigão physics check for ridge.py: DLR coplanar lidar w at 50-300 m above the ground against the response.

Bars and results: docs/research/ridge-lift.md (Validation 1, Physics validation results).
Data: NCAR EOL datasets 536.011 (ISFS 5-minute) and 536.085 (coplanar lidar), May-June 2017, in one folder each.

uv run --with numpy==2.2.6 --with scipy==1.18.1 --with pillow==13.0.0 --with pmtiles==3.4.1 --with netcdf4 \
  python validate_perdigao.py --isfs DIR --lidar DIR --out report.json
"""

import argparse
import glob
import json
import math

import netCDF4
import numpy as np

import ridge

WINDOW_S = 600
TOWER, TOWER_Z = "tse04", 98.0  # 100 m tower on the south-west ridge crest, upwind in south-west flow
TOWER_AT = (39.70597, -7.74372)
FACING = 236.0  # wind direction straight up the transect, onto the south-west ridge's outer face
SECTOR = 30.0
MIN_SPEED, MIN_SAMPLES = 4.0, 50
HEIGHTS = np.arange(50.0, 301.0, 25.0)
BANDS = {"50-150 m": (50.0, 150.0), "150-300 m": (150.0, 300.0)}  # above the ground
SLOPES = {"upwind ridge, windward face": (-1800.0, -1500.0),
          # Linear theory puts w near 0 straight over the crest: a check of the lidar's own bias there
          "over upwind crest": (-1480.0, -1380.0), "lee of upwind ridge": (-1300.0, -700.0),
          "inner slope, second ridge": (-600.0, -100.0)}
X_BIN, H_BIN = 100.0, 50.0
EARTH_R = 6371000.0


def tower(isfs_dir):
    """10-minute tower wind (toward-vector) and Δθ over the tower, keyed by window start (epoch s)."""
    out = {}
    for path in sorted(glob.glob(f"{isfs_dir}/isfs_qc_tiltcor_*.nc")):
        with netCDF4.Dataset(path) as d:
            epoch = netCDF4.date2num(netCDF4.num2date(d["time"][:], d["time"].units), "seconds since 1970-01-01")
            cols = {k: np.ma.filled(d[f"{k}_{TOWER}"][:].astype(float), np.nan)  # a sensor down all day is absent
                    if f"{k}_{TOWER}" in d.variables else np.full(len(epoch), np.nan)
                    for k in ("u_100m", "v_100m", "T_100m", "T_2m")}
        start = (epoch // WINDOW_S) * WINDOW_S
        for s in np.unique(start):
            m = start == s
            if not np.isfinite(cols["u_100m"][m]).any():
                continue
            u, v = np.nanmean(cols["u_100m"][m]), np.nanmean(cols["v_100m"][m])
            theta = np.nanmean(cols["T_100m"][m]) - np.nanmean(cols["T_2m"][m]) + 0.0098 * TOWER_Z
            out[float(s)] = (u, v, theta)  # ISFS u, v blow toward east and north
    return out


RIDGE_H = 250.0  # upwind ridge height over the plain to the south-west, for the Froude number
G = 9.81


def stability(dtheta, speed):
    """Class by Δθ over the tower, stable split by Froude number U / (N·H); unknown without both temperatures."""
    if not np.isfinite(dtheta):
        return "unknown"
    if dtheta < -0.5:
        return "unstable"
    if dtheta <= 0.5:
        return "neutral"
    n = math.sqrt(G / 290.0 * dtheta / TOWER_Z)
    return "stable, Froude < 1" if speed / (n * RIDGE_H) < 1 else "stable, Froude >= 1"


def speed_bin(speed):
    return "4-7" if speed < 7 else "7-10" if speed < 10 else ">=10"


def transect(d):
    """Lat/lon of each lidar x and the unit vector from lidar 1 toward lidar 2."""
    l1, l2 = (d.lidar1_lat, d.lidar1_lon), (d.lidar2_lat, d.lidar2_lon)
    dy = math.radians(l2[0] - l1[0]) * EARTH_R
    dx = math.radians(l2[1] - l1[1]) * EARTH_R * math.cos(math.radians(l1[0]))
    n = math.hypot(dx, dy)
    return l1, (dx / n, dy / n)


def point(l1, unit, x):
    """x counts metres from lidar 1, negative toward lidar 2."""
    lat = l1[0] + math.degrees(-x * unit[1] / EARTH_R)
    lon = l1[1] + math.degrees(-x * unit[0] / (EARTH_R * math.cos(math.radians(l1[0]))))
    return lat, lon


class Model:
    """Float response every 25 m, and the shipped int8 planes blended linearly in height, along the transect."""

    def __init__(self, src, l1, unit, xs):
        self.xs = xs
        self.px = {}
        z = ridge.ZOOM
        tiles = {}
        for x in xs:
            lat, lon = point(l1, unit, x)
            n = 2 ** z
            fx, fy = (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
            self.px[x] = (int(fx), int(fy), (fy % 1) * ridge.SIZE, (fx % 1) * ridge.SIZE)
            tiles.setdefault((int(fx), int(fy)), None)
        self.float, self.coded, self.ground = {}, {}, {}
        for (tx, ty) in tiles:
            cell, _ = ridge.cell_m(z, ty)
            halo = ridge.halo_px(cell)
            h, _ = ridge.window(src.tile, z, tx, ty, halo)
            planes = ridge.response(h, cell, halo, heights=tuple(HEIGHTS))
            self.float[(tx, ty)] = planes
            data, _ = ridge.build_tile(src.tile, z, tx, ty, src.pin)
            self.coded[(tx, ty)] = ridge.decode_tile(data)
            self.ground[(tx, ty)] = h[halo:halo + ridge.SIZE, halo:halo + ridge.SIZE]

    def speedup_terms(self, src, lat, lon, z_agl):
        """Potential-flow along-wind speed-up at a point: 1 + c²·A + 2cs·B + s²·C for a wind toward (c, s).

        A forecast's wind is the flow over its own smooth terrain, so the crest tower's wind is divided by this before
        it drives the response, as the client's forecast wind would.
        """
        z = ridge.ZOOM
        tx, ty = ridge.tile_of(lat, lon, z)
        n = 2 ** z
        r = int(((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n - ty) * ridge.SIZE)
        c = int(((lon + 180) / 360 * n - tx) * ridge.SIZE)
        cell, _ = ridge.cell_m(z, ty)
        halo = ridge.halo_px(cell)
        h, _ = ridge.window(src.tile, z, tx, ty, halo)
        spec, ke, kn, m = ridge.spectrum(h, cell, halo)
        k = np.hypot(ke, kn)
        k[0, 0] = 1.0
        decay = spec * np.exp(-k * z_agl) / k
        return tuple(float(ridge.sfft.irfft2(a * b * decay, s=(m, m))[halo + r, halo + c])
                     for a, b in ((ke, ke), (ke, kn), (kn, kn)))

    def ground_m(self, x):
        tx, ty, r, c = self.px[x]
        return float(self.ground[(tx, ty)][int(r), int(c)])

    def float_w(self, x, agl, u, v):
        tx, ty, r, c = self.px[x]
        planes = self.float[(tx, ty)]
        i = int(np.argmin(np.abs(HEIGHTS - agl)))
        return u * planes[2 * i][int(r), int(c)] + v * planes[2 * i + 1][int(r), int(c)]

    def coded_w(self, x, agl, u, v):
        """Shipped planes: bilinear in each plane at its own resolution, linear between plane heights."""
        tx, ty, r, c = self.px[x]
        p = self.coded[(tx, ty)]["planes"]

        def sample(plane):
            f = plane.shape[0] / ridge.SIZE
            rr, cc = r * f - 0.5, c * f - 0.5
            last = plane.shape[0] - 2
            r0, c0 = int(np.clip(math.floor(rr), 0, last)), int(np.clip(math.floor(cc), 0, last))
            a, b = np.clip(rr - r0, 0, 1), np.clip(cc - c0, 0, 1)
            return ((1 - a) * (1 - b) * plane[r0, c0] + (1 - a) * b * plane[r0, c0 + 1]
                    + a * (1 - b) * plane[r0 + 1, c0] + a * b * plane[r0 + 1, c0 + 1])

        hs = ridge.HEIGHTS_M
        i = 0 if agl < hs[1] else 1
        k = np.clip((agl - hs[i]) / (hs[i + 1] - hs[i]), 0, 1)
        e = (1 - k) * sample(p[2 * i]) + k * sample(p[2 * i + 2])
        n = (1 - k) * sample(p[2 * i + 1]) + k * sample(p[2 * i + 3])
        return u * e + v * n


def stats(rows):
    obs, fl, co, noise, speed = (np.array([r[i] for r in rows]) for i in (1, 2, 3, 4, 5))
    err = fl - obs
    windows = sorted({r[0] for r in rows})
    # Windows of one day share weather, so the standard error comes from day means, not from windows or cells
    day_err = {}
    for r in rows:
        day_err.setdefault(r[0] // 86400, []).append(r[2] - r[1])
    per_day = np.array([np.mean(v) for v in day_err.values()])
    return {
        "windows": len(windows), "days": len(per_day), "pairs": len(rows), "verified": len(windows) >= MIN_SAMPLES,
        "mae_mps": float(np.mean(np.abs(err))), "mae_coded_mps": float(np.mean(np.abs(co - obs))),
        "coded_minus_float_mps": float(np.mean(np.abs(co - fl))),
        # Noise of a box mean; the scored box median runs close to it on these data
        "noise_floor_mae_mps": float(np.mean(noise) * math.sqrt(2 / math.pi)),
        "rmse_mps": float(np.sqrt(np.mean(err ** 2))),
        # Error of the model against the true window mean: measured RMSE with the sampling noise taken out
        "rmse_noise_removed_mps": float(np.sqrt(max(0.0, np.mean(err ** 2) - np.mean(noise ** 2)))),
        "bias_mps": float(err.mean()), "bias_se_days_mps": float(per_day.std(ddof=1) / math.sqrt(len(per_day)))
        if len(per_day) > 1 else None,
        "obs_mean_mps": float(obs.mean()), "model_mean_mps": float(fl.mean()),
        "obs_per_wind_mean": float(np.mean(obs / speed)), "model_per_wind_mean": float(np.mean(fl / speed))}


def day_se(values):
    days = {}
    for t, x in values:
        days.setdefault(t // 86400, []).append(x)
    means = np.array([np.mean(v) for v in days.values()])
    return float(means.std(ddof=1) / math.sqrt(len(means))) if len(means) > 1 else None


def scores(pairs):
    out = {}
    for key, rows in sorted(pairs.items()):
        out[" / ".join(key)] = stats(rows)
        out[" / ".join(key)]["obs_per_wind_se_days"] = day_se([(r[0], r[1] / r[5]) for r in rows])
        out[" / ".join(key)]["model_per_wind_se_days"] = day_se([(r[0], r[2] / r[5]) for r in rows])
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--isfs", required=True)
    p.add_argument("--lidar", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--etag")
    p.add_argument("--w-cap", type=float, default=math.inf, help="drop lidar w beyond this many m/s")
    p.add_argument("--mean", action="store_true", help="box mean instead of box median (sensitivity check)")
    p.add_argument("--crest-wind", action="store_true", help="drive the model with the crest tower's wind as measured")
    args = p.parse_args()
    wind = tower(args.isfs)
    src = ridge.Mapterhorn(args.etag)
    pairs, model, dropped = {}, None, {"direction": 0, "speed": 0, "no_tower": 0}
    terms = None
    for path in sorted(glob.glob(f"{args.lidar}/coplanar_*.nc")):
        with netCDF4.Dataset(path) as d:
            l1, unit = transect(d)
            X, Z = d["x_coord"][:], d["z_coord"][:]
            xs = X[0]
            if model is None:
                keep = [float(x) for x in xs if any(a <= x <= b for a, b in SLOPES.values())]
                model = Model(src, l1, unit, keep)
                terms = model.speedup_terms(src, *TOWER_AT, TOWER_Z)
            times = float(d["base_time"][:]) + d["time_offset"][:]
            start = (times // WINDOW_S) * WINDOW_S
            for s in np.unique(start):
                if s not in wind:
                    dropped["no_tower"] += 1
                    continue
                u, v, dtheta = wind[s]
                tower_speed = math.hypot(u, v)
                if args.crest_wind or not np.isfinite(tower_speed) or tower_speed == 0:
                    speedup = 1.0
                else:
                    cs, sn = u / tower_speed, v / tower_speed
                    speedup = 1 + cs * cs * terms[0] + 2 * cs * sn * terms[1] + sn * sn * terms[2]
                u, v = u / speedup, v / speedup
                speed = math.hypot(u, v)
                frm = (math.degrees(math.atan2(-u, -v)) + 360) % 360
                if not np.isfinite(speed) or abs((frm - FACING + 180) % 360 - 180) > SECTOR:
                    dropped["direction"] += 1
                    continue
                if speed < MIN_SPEED:
                    dropped["speed"] += 1
                    continue
                idx = np.nonzero(start == s)[0]
                block = np.ma.filled(d["w"][idx[0]:idx[-1] + 1], np.nan)
                block[np.abs(block) > args.w_cap] = np.nan
                for slope, (a, b) in SLOPES.items():
                    for xb in np.arange(a, b, X_BIN):
                        cols = np.nonzero((xs >= xb) & (xs < xb + X_BIN))[0]
                        xc = float(xs[cols[len(cols) // 2]])
                        ground = model.ground_m(xc)
                        for hb in np.arange(50.0, 300.0, H_BIN):
                            rows = np.nonzero((Z[:, cols[0]] - ground >= hb) & (Z[:, cols[0]] - ground < hb + H_BIN))[0]
                            sel = np.ix_(rows, cols)
                            values = block[(slice(None),) + sel].reshape(len(block), -1)
                            series = np.nanmean(values, axis=1)
                            series = series[np.isfinite(series)]
                            values = values[np.isfinite(values)]
                            if values.size < 5 or len(series) < 3:
                                continue
                            # The windward face has heavy-tailed retrieval errors (|w| to 50 m/s); a median of every
                            # scan and cell in the box resists them without the pull toward 0 that a cap gives.
                            obs = float(values.mean()) if args.mean else float(np.median(values))
                            # Noise of the window mean from scan-to-scan scatter: retrieval noise (white, matches
                            # w_uncertainty) plus fast turbulence. Eddies lasting several scans are missed, so this
                            # understates the noise and rmse_noise_removed is an upper bound.
                            noise = float(series.std(ddof=1) / math.sqrt(len(series)))
                            agl = hb + H_BIN / 2
                            band = next(b for b, (lo, hi) in BANDS.items() if lo <= hb < hi)
                            key = (slope, band, stability(dtheta, speed), speed_bin(speed))
                            pairs.setdefault(key, []).append((s, obs, model.float_w(xc, agl, u, v),
                                                              model.coded_w(xc, agl, u, v), noise, speed))
    report = {"tower": TOWER, "facing": FACING, "speedup_terms": terms, "crest_wind": args.crest_wind,
              "w_cap": args.w_cap if math.isfinite(args.w_cap) else None, "mean": args.mean,
              "days": len({int(r[0] // 86400) for rows in pairs.values() for r in rows}),
              "dropped_windows": dropped, "bins": scores(pairs),
              "pooled": scores({k[:3]: [r for kk, rows in pairs.items() if kk[:3] == k[:3] for r in rows]
                                for k in pairs})}
    with open(args.out, "w") as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
