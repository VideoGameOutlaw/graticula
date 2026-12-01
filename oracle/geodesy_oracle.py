"""Independent oracle for graticula's geodesy and projections. Standard library only.

Nothing here follows the algorithms in src: geodesics come from integrating the equation of motion of a
particle constrained to the ellipsoid in 3-D with 34-digit decimals, rhumb lines and areas from Gauss-Legendre
quadrature of their defining integrals, and transverse Mercator from a complex contour integral.

Usage: geodesy_oracle.py OUT.json
"""
import cmath
import json
import math
import random
import sys
from decimal import Decimal as D, getcontext

getcontext().prec = 34
ONE, TWO = D(1), D(2)


def d_atan(x):
    """Arctangent by argument halving and Taylor series."""
    if x < 0:
        return -d_atan(-x)
    if x > 1:
        return PI / 2 - d_atan(1 / x)
    k = 0
    while x > D("0.02"):
        x = x / (1 + (1 + x * x).sqrt())
        k += 1
    s, t, x2, n = D(0), x, x * x, 1
    while abs(t) > D("1e-36"):
        s += t / n
        t = -t * x2
        n += 2
    return s * (2 ** k)


def d_pi():
    # Machin
    def at(inv):
        x = ONE / inv
        s, t, n = D(0), x, 1
        while abs(t) > D("1e-38"):
            s += t / n
            t = -t * x * x
            n += 2
        return s
    return 4 * (4 * at(5) - at(239))


PI = d_pi()


def d_atan2(y, x):
    if x > 0:
        return d_atan(y / x)
    if x < 0:
        return d_atan(y / x) + (PI if y >= 0 else -PI)
    return PI / 2 if y > 0 else (-PI / 2 if y < 0 else D(0))


def d_sincos(x):
    x = x % (2 * PI)
    k = 8
    y = x / (2 ** k)
    s, c, t, n = D(0), D(0), ONE, 0
    while abs(t) > D("1e-40") or n < 4:
        if n % 4 == 0:
            c += t
        elif n % 4 == 1:
            s += t
        elif n % 4 == 2:
            c -= t
        else:
            s -= t
        n += 1
        t = t * y / n
    for _ in range(k):
        s, c = 2 * s * c, c * c - s * s
    return s, c


def geodesic_direct(a, f, lat, lon, azi, s12):
    """Integrate r'' = -(r'^T H r') / |n|^2 n with extrapolated midpoint (GBS) steps in decimals."""
    a, f = D(a), D(f)
    e2 = f * (2 - f)
    q = 1 / (1 - e2)  # z weight: x^2 + y^2 + q z^2 = a^2
    sp, cp = d_sincos(D(lat) * PI / 180)
    sl, cl = d_sincos(D(lon) * PI / 180)
    sa, ca = d_sincos(D(azi) * PI / 180)
    nu = a / (1 - e2 * sp * sp).sqrt()
    r = [nu * cp * cl / a, nu * cp * sl / a, nu * (1 - e2) * sp / a]
    v = [-sl * sa - sp * cl * ca, cl * sa - sp * sl * ca, cp * ca]
    y = r + v

    def acc(y):
        x, yy, z, vx, vy, vz = y
        zq = z * q
        k = (vx * vx + vy * vy + q * vz * vz) / (x * x + yy * yy + zq * zq)
        return [vx, vy, vz, -k * x, -k * yy, -k * zq]

    S = D(s12) / a
    n_steps = max(1, int(abs(S) / D("0.16")) + 1)
    H = S / n_steps
    seq = [2, 4, 6, 8, 10, 12, 14, 16]
    for _ in range(n_steps):
        f0 = acc(y)
        table = []
        for j, n in enumerate(seq):
            h = H / n
            p = y
            c = [p[i] + h * f0[i] for i in range(6)]
            for _m in range(1, n):
                g = acc(c)
                p, c = c, [p[i] + 2 * h * g[i] for i in range(6)]
            g = acc(c)
            row = [[(c[i] + p[i] + h * g[i]) / 2 for i in range(6)]]
            for k in range(1, j + 1):
                w = D(seq[j]) / D(seq[j - k])
                w = w * w - 1
                row.append([row[k - 1][i] + (row[k - 1][i] - table[j - 1][k - 1][i]) / w for i in range(6)])
            table.append(row)
        y = table[-1][-1]
    x, yy, z, vx, vy, vz = y
    lat2 = d_atan2(z * q, (x * x + yy * yy).sqrt())
    lon2 = d_atan2(yy, x)
    sp, cp = d_sincos(lat2)
    sl, cl = d_sincos(lon2)
    east = -sl * vx + cl * vy
    north = -sp * cl * vx - sp * sl * vy + cp * vz
    azi2 = d_atan2(east, north)
    k = 180 / PI
    return lat2 * k, lon2 * k, azi2 * k


# ---- double precision quadrature -------------------------------------------------------------------------------
def gauss_nodes(n):
    xs, ws = [], []
    for i in range(n):
        x = math.cos(math.pi * (i + 0.75) / (n + 0.5))
        for _ in range(100):
            p0, p1 = 1.0, x
            for k in range(2, n + 1):
                p0, p1 = p1, ((2 * k - 1) * x * p1 - (k - 1) * p0) / k
            dp = n * (x * p1 - p0) / (x * x - 1)
            dx = p1 / dp
            x -= dx
            if abs(dx) < 1e-16:
                break
        xs.append(x)
        ws.append(2 / ((1 - x * x) * dp * dp))
    return xs, ws


GX, GW = gauss_nodes(24)


def integrate(fn, a, b, parts=1):
    acc = []
    for i in range(parts):
        lo, hi = a + (b - a) * i / parts, a + (b - a) * (i + 1) / parts
        m, h = (lo + hi) / 2, (hi - lo) / 2
        acc += [w * fn(m + h * x) * h for x, w in zip(GX, GW)]
    if acc and isinstance(acc[0], complex):
        return complex(math.fsum(z.real for z in acc), math.fsum(z.imag for z in acc))
    return math.fsum(acc)


A, F = 6378137.0, 1 / 298.257223563
E2 = F * (2 - F)
E = math.sqrt(E2)


def rho(p):
    return A * (1 - E2) / (1 - E2 * math.sin(p) ** 2) ** 1.5


def nu(p):
    return A / math.sqrt(1 - E2 * math.sin(p) ** 2)


def rhumb(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians((lon2 - lon1 + 540) % 360 - 180)
    parts = 12
    m = integrate(rho, p1, p2, parts)
    psi = integrate(lambda p: rho(p) / (nu(p) * math.cos(p)), p1, p2, parts)
    if abs(p2 - p1) < 1e-15:
        return abs(dl) * nu(p1) * math.cos(p1), 90.0 if dl > 0 else -90.0
    return math.hypot(m, m * dl / psi), math.degrees(math.atan2(dl, psi))


def tmerc(lat, dlon):
    """x + iy of transverse Mercator (k0 = 1): solve q(phi) = q(lat) + i dlon for complex phi, then integrate rho."""
    p = math.radians(lat)
    lam = math.radians(dlon)
    w = cmath.atanh(complex(math.sin(p), 0)) - E * cmath.atanh(complex(E * math.sin(p), 0)) + 1j * lam
    phi = cmath.asin(cmath.tanh(w))
    for _ in range(50):
        s = cmath.sin(phi)
        g = cmath.atanh(s) - E * cmath.atanh(E * s) - w
        d = g * cmath.cos(phi) * (1 - E2 * s * s) / (1 - E2)
        phi -= d
        if abs(d) < 1e-17:
            break
    z = integrate(lambda t: A * (1 - E2) / (1 - E2 * cmath.sin(phi * t) ** 2) ** 1.5 * phi, 0.0, 1.0, 6)
    return z.imag, z.real


def conformal_lat(p):
    return 2 * math.atan(math.tan(math.pi / 4 + p / 2) * ((1 - E * math.sin(p)) / (1 + E * math.sin(p))) ** (E / 2)) - math.pi / 2


def isometric(p):
    return integrate(lambda t: rho(t) / (nu(t) * math.cos(t)), 0.0, p, 8)


def lcc(lat, lon, lat0, lat1, lat2):
    m = lambda f: nu(f) * math.cos(f) / A
    p1, p2 = math.radians(lat1), math.radians(lat2)
    n = (math.log(m(p1)) - math.log(m(p2))) / (isometric(p2) - isometric(p1))
    FF = m(p1) / n * math.exp(n * isometric(p1))
    r = lambda f: A * FF * math.exp(-n * isometric(f))
    t = n * math.radians(lon)
    rr = r(math.radians(lat))
    return rr * math.sin(t), r(math.radians(lat0)) - rr * math.cos(t)


def zone_area(p):
    """Area between the equator and latitude p, per radian of longitude, over A^2."""
    return integrate(lambda t: rho(t) * nu(t) * math.cos(t), 0.0, p, 8) / A ** 2


def albers(lat, lon, lat0, lat1, lat2):
    m = lambda f: nu(f) * math.cos(f) / A
    p1, p2, p0 = (math.radians(x) for x in (lat1, lat2, lat0))
    n = (m(p1) ** 2 - m(p2) ** 2) / (2 * (zone_area(p2) - zone_area(p1)))
    C = m(p1) ** 2 + 2 * n * zone_area(p1)
    r = lambda f: A * math.sqrt(C - 2 * n * zone_area(f)) / n
    t = n * math.radians(lon)
    rr = r(math.radians(lat))
    return rr * math.sin(t), r(p0) - rr * math.cos(t)


def geodesic_area(lat1, azi1, s):
    """Area between a geodesic and the equator, from the direct solution and quadrature of its latitude."""
    def rates(y):
        p, l, al, _ = y
        c = math.cos(al) / rho(p)
        dl = math.sin(al) / (nu(p) * math.cos(p))
        z = B_AREA(math.sin(p))
        return (c, dl, math.sin(al) * math.tan(p) / nu(p), z * dl)
    y = (math.radians(lat1), 0.0, math.radians(azi1), 0.0)
    n = 600
    h = s / n
    for _ in range(n):
        ks = rk6(rates, y, h)
        y = ks
    return y[3]


def B_AREA(x):
    """Zone area from the equator to sin(phi) = x, per radian."""
    return A * A * (1 - E2) / 2 * (x / (1 - E2 * x * x) + math.atanh(E * x) / E)


def rk6(fn, y, h):
    """Gragg extrapolation of order 8, one step."""
    seq = [2, 4, 6, 8]
    f0 = fn(y)
    table = []
    for j, n in enumerate(seq):
        hh = h / n
        p = y
        c = tuple(p[i] + hh * f0[i] for i in range(4))
        for _ in range(1, n):
            g = fn(c)
            p, c = c, tuple(p[i] + 2 * hh * g[i] for i in range(4))
        g = fn(c)
        row = [tuple((c[i] + p[i] + hh * g[i]) / 2 for i in range(4))]
        for k in range(1, j + 1):
            w = (seq[j] / seq[j - k]) ** 2 - 1
            row.append(tuple(row[k - 1][i] + (row[k - 1][i] - table[j - 1][k - 1][i]) / w for i in range(4)))
        table.append(row)
    return table[-1][-1]


def main():
    rnd = random.Random(20260101)
    out = {"geodesic": [], "rhumb": [], "tmerc": [], "lcc": [], "albers": [], "area": [], "conformal": []}
    ells = [(6378137.0, "1/298.257223563"), (6378137.0, "0"), (6378137.0, "1/150"), (6400000.0, "-1/150"), (6400000.0, "0.02")]
    for a, fs in ells:
        num, _, den = fs.partition("/")
        f = D(num) / D(den or 1)
        n = 70 if fs == "1/298.257223563" else 14
        for i in range(n):
            lat = round(rnd.uniform(-89.9, 89.9), 3)
            azi = round(rnd.uniform(-180, 180), 3)
            kind = i % 7
            s = (rnd.uniform(1, 100) if kind == 0 else rnd.uniform(1e3, 1e5) if kind == 1 else rnd.uniform(1e5, 1.0e7) if kind < 4 else
                 rnd.uniform(1.0e7, 1.95e7) if kind < 6 else rnd.uniform(1.96e7, 1.999e7))
            s = round(s, 3)
            lat2, lon2, azi2 = geodesic_direct(a, f, lat, 0, azi, s)
            out["geodesic"].append([a, float(f), lat, azi, s, str(lat2), str(lon2), str(azi2)])
    for _ in range(60):
        la1, la2 = round(rnd.uniform(-85, 85), 3), round(rnd.uniform(-85, 85), 3)
        if rnd.random() < 0.3:
            la2 = round(la1 + rnd.uniform(-1, 1) * 10 ** rnd.uniform(-3, 0), 6)
        lo = round(rnd.uniform(-179, 179), 3)
        s, az = rhumb(la1, 0.0, la2, lo)
        out["rhumb"].append([la1, lo, la2, s, az])
    for _ in range(200):
        lat, dl = round(rnd.uniform(-89, 89), 3), round(rnd.uniform(-40, 40), 3)
        x, y = tmerc(lat, dl)
        out["tmerc"].append([lat, dl, x, y])
    for _ in range(60):
        lat, lon = round(rnd.uniform(-50, 85), 3), round(rnd.uniform(-170, 170), 3)
        out["lcc"].append([lat, lon, *lcc(lat, lon, 40.0, 25.0, 55.0)])
        out["albers"].append([lat, lon, *albers(lat, lon, 40.0, 25.0, 55.0)])
        out["conformal"].append([lat, math.degrees(conformal_lat(math.radians(lat)))])
    for _ in range(40):
        lat = round(rnd.uniform(-70, 70), 3)
        # Keep clear of the poles, where the area integrand is singular.
        azi = round(rnd.choice([-1, 1]) * rnd.uniform(50, 130), 3)
        s = round(rnd.uniform(1e5, 1.2e7), 1)
        out["area"].append([lat, azi, s, geodesic_area(lat, azi, s)])
    with open(sys.argv[1], "w") as fh:
        json.dump(out, fh, indent=0)
        fh.write("\n")


main()
