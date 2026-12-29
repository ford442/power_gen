// =============================================================
// seg_rotor.cpp  –  SEG roller plant step (see seg_rotor.h)
// =============================================================

#include "seg_rotor.h"
#include "../../../generated/constants.h"

#include <algorithm>
#include <cmath>

using Drive = power_gen::SegDriveConstants;
using Hold = power_gen::SegHoldConstants;
using power_gen::SegForceLayout;
using power_gen::SegForceRing;

namespace {

constexpr double PI = 3.14159265358979323846;
/// Slower than this along the orbit is standing still, m/s.
constexpr double CREEP_MS = 1e-9;

double drag_factor(double w) {
    return Drive::EDDY_K / (1.0 + w / Drive::EDDY_SPEED_ARM) + Drive::VISC_K;
}

/// The energy table of a ring for one polarity.
struct Magnet {
    double a0, a1, a2, b0, b1;

    Magnet(const SegForceRing& r, double polarity) {
        const double sign = polarity < 0.0 ? -1.0 : 1.0;
        a0 = r.even[0] - sign * r.odd[0];
        a1 = r.even[1] - sign * r.odd[1];
        a2 = r.even[2] - sign * r.odd[2];
        b0 = r.even[3] - sign * r.odd[3];
        b1 = r.even[4] - sign * r.odd[4];
    }
    double pull(double out, double up) const { return a0 + out * (a1 + out * a2) + up * up * b1; }
    double lift(double out, double up) const { return -2.0 * up * (b0 + out * b1); }
};

/// One implicit step along one axis between a stop at 0 and one at `max`.
/// Returns the push of the stop at 0, N.
double slide(double& pos, double& vel, double force, double stiffness, double mass, double h, double max) {
    const double inertia = 1.0 + h / Hold::DAMPING_S + h * h * std::max(0.0, stiffness) / mass;
    const double free = (vel + h * force / mass) / inertia;
    const double at = pos + h * free;
    const double to = std::clamp(at, 0.0, max);
    vel = to == at ? free : (to - pos) / h;
    pos = to;
    return at < 0.0 ? mass * inertia * (vel - free) / h : 0.0;
}

double orbit_inertia(const SegForceLayout& layout, const double* out) {
    double m = 0.0;
    for (int i = 0; i < layout.ringCount; ++i) {
        const SegForceRing& r = layout.rings[i];
        const double arm = 1.0 + out[i] / r.orbitM;
        m += r.count * r.massKg * arm * arm;
    }
    return m;
}

void load(const float* from, double* to) { for (int i = 0; i < 3; ++i) to[i] = from[i]; }
void store(const double* from, float* to) { for (int i = 0; i < 3; ++i) to[i] = static_cast<float>(from[i]); }

} // namespace

const SegForceLayout& seg_layout(const SegState& s) {
    const int i = static_cast<int>(s.layoutIndex);
    return power_gen::SEG_FORCE_LAYOUTS[i >= 0 && i < power_gen::SEG_FORCE_LAYOUT_COUNT ? i : 0];
}

float seg_gauge_volts(const SegState& s) {
    return std::min(static_cast<float>(Drive::GAUGE_SPEED_MAX), s.omega * 100.f)
         * s.excitation * static_cast<float>(Drive::GAUGE_VOLTS_PER_SPEED);
}

void seg_rotor_step(SegState& s, double dt, double drive, double brake) {
    if (!(dt > 0.0)) return;
    const SegForceLayout& layout = seg_layout(s);
    const int rings = layout.ringCount;
    const double vRef = layout.rings[0].orbitM * Drive::OMEGA_REF_RPM * PI / 30.0;
    const double clearance = layout.gapM * Hold::CAGE_CLEARANCE_GAPS;
    const double excitation = s.excitation;
    const double field = Drive::FIELD_BASE + Drive::FIELD_SPAN * excitation;

    double out[3], outV[3], up[3], upV[3], spin[3];
    load(s.outM, out);
    load(s.outMs, outV);
    load(s.upM, up);
    load(s.upMs, upV);
    for (int i = 0; i < 3; ++i) spin[i] = std::max(0.0, static_cast<double>(s.spin[i])) * vRef;
    double contact[3]{}, weight[3]{}, spinMass[3]{};
    bool grips[3]{};
    double orbitMass = 0.0;
    for (int i = 0; i < rings; ++i) {
        const SegForceRing& r = layout.rings[i];
        orbitMass += r.count * r.massKg;
        spinMass[i] = r.count * r.spinInertiaRatio * r.massKg;
    }
    const double fullDrive = orbitMass * vRef / (Drive::HEFT * Drive::TIME_SCALE_S);

    // The margin absorbs a float32 dt, so both plants take the same substeps.
    const int n = std::max(1, static_cast<int>(std::ceil(dt / Drive::SUBSTEP_S - 1e-4)));
    const double h = dt / n;
    double v = std::max(0.0, static_cast<double>(s.omega)) * vRef;
    double mass = orbit_inertia(layout, out);
    double phase = s.phase;

    for (int step = 0; step < n; ++step) {
        // 1. Orbit: drive, eddy and viscous drag, pickup load.
        const double w = v / vRef;
        const double volts = std::min(Drive::GAUGE_SPEED_MAX, w * 100.0) * excitation * Drive::GAUGE_VOLTS_PER_SPEED;
        const double drag = fullDrive * drag_factor(w) / vRef
            + (v > 0.0 && s.loadOhm > 0.f ? volts * volts / (s.loadOhm * v * v) : 0.0);
        v = (v + h * fullDrive * drive * field / mass) / (1.0 + h * drag / mass);
        v = std::max(0.0, v - h * fullDrive * std::max(0.0, brake) / mass);

        // 2. Hold: magnets against the centrifugal load, weight on the thrust face.
        for (int i = 0; i < rings; ++i) {
            const SegForceRing& r = layout.rings[i];
            const Magnet magnet(r, s.polarity);
            const double centrifugal = r.massKg * v * v / r.orbitM;
            const double share = r.count * r.massKg / mass;
            contact[i] = slide(
                out[i], outV[i],
                centrifugal * (1.0 + out[i] / r.orbitM) - magnet.pull(out[i], up[i]),
                magnet.a1 + 2.0 * out[i] * magnet.a2 + centrifugal * (4.0 * share - 1.0) / r.orbitM,
                r.massKg, h, clearance);
            weight[i] = slide(
                up[i], upV[i],
                magnet.lift(out[i], up[i]) - r.massKg * Hold::GRAVITY_MS2,
                2.0 * (magnet.b0 + out[i] * magnet.b1),
                r.massKg, h, clearance);
            const double next = orbit_inertia(layout, out);
            v *= mass / next;
            mass = next;
        }

        // 3. Grip: friction brings the spin to no-slip, as far as it reaches.
        double turning = mass;
        double momentum = mass * v;
        for (int i = 0; i < rings; ++i) {
            grips[i] = contact[i] > 0.0;
            if (!grips[i]) continue;
            turning += spinMass[i];
            momentum += spinMass[i] * spin[i];
        }
        for (int pass = 0; pass < rings; ++pass) {
            bool settled = true;
            for (int i = 0; i < rings; ++i) {
                if (!grips[i]) continue;
                const double needed = spinMass[i] * (momentum / turning - spin[i]);
                const double limit = Hold::GRIP_MU * contact[i] * layout.rings[i].count * h;
                if (std::abs(needed) <= limit) continue;
                const double given = needed < 0.0 ? -limit : limit;
                turning -= spinMass[i];
                momentum -= spinMass[i] * spin[i] + given;
                spin[i] += given / spinMass[i];
                grips[i] = false;
                settled = false;
            }
            if (settled) break;
        }
        v = momentum / turning;

        // 4. Rolling and bearing losses: they bring the rollers to rest.
        double losses = 0.0;
        for (int i = 0; i < rings; ++i) {
            const double loss = layout.rings[i].count * (Hold::ROLLING_C * contact[i] + Hold::BEARING_MU * weight[i]);
            if (grips[i]) losses += loss;
            else spin[i] = std::max(0.0, spin[i] - h * loss / spinMass[i]);
        }
        v = std::max(0.0, v - h * losses / turning);
        if (v < CREEP_MS) v = 0.0;
        for (int i = 0; i < rings; ++i) if (grips[i]) spin[i] = v;
        phase += Drive::PHASE_RATE * (v / vRef) * h;
    }

    const double w = v / vRef;
    s.omega = static_cast<float>(w);
    for (double& rim : spin) rim /= vRef;
    store(out, s.outM);
    store(outV, s.outMs);
    store(up, s.upM);
    store(upV, s.upMs);
    store(spin, s.spin);
    s.phase = static_cast<float>(phase);
    s.corona = static_cast<float>(std::clamp((w - Drive::CORONA_START) / Drive::CORONA_SPAN, 0.0, 1.0) * field);
    s.energyLevel = s.omega;
}
