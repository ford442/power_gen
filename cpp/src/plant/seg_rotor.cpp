// =============================================================
// seg_rotor.cpp  –  SEG roller plant step (see seg_rotor.h)
// =============================================================

#include "seg_rotor.h"
#include "../../../generated/constants.h"

#include <algorithm>
#include <cmath>

using Drive = power_gen::SegDriveConstants;

double seg_drag_factor(double w) {
    return Drive::EDDY_K / (1.0 + w / Drive::EDDY_SPEED_ARM) + Drive::VISC_K;
}

float seg_gauge_volts(const SegState& s) {
    return std::min(static_cast<float>(Drive::GAUGE_SPEED_MAX), s.omega * 100.f)
         * s.excitation * static_cast<float>(Drive::GAUGE_VOLTS_PER_SPEED);
}

void seg_rotor_step(SegState& s, double dt, double drive, double brake) {
    if (!(dt > 0.0)) return;
    // The margin absorbs a float32 dt, so both plants take the same substeps.
    const int n = std::max(1, static_cast<int>(std::ceil(dt / Drive::SUBSTEP_S - 1e-4)));
    const double h = dt / n;
    const double gain = h / (Drive::HEFT * Drive::TIME_SCALE_S);
    const double field = Drive::FIELD_BASE + Drive::FIELD_SPAN * static_cast<double>(s.excitation);
    double w = std::max(0.0, static_cast<double>(s.omega));
    double phase = s.phase;
    for (int i = 0; i < n; ++i) {
        // Drag factor at the old speed, applied to the new one: a step cannot
        // overshoot zero or add speed. The brake stops the rotor, never turns it.
        w = (w + gain * drive * field) / (1.0 + gain * seg_drag_factor(w));
        w = std::max(0.0, w - gain * std::max(0.0, brake));
        phase += Drive::PHASE_RATE * w * h;
    }
    s.omega = static_cast<float>(w);
    s.phase = static_cast<float>(phase);
    s.corona = static_cast<float>(std::clamp((w - Drive::CORONA_START) / Drive::CORONA_SPAN, 0.0, 1.0) * field);
    s.energyLevel = s.omega;
}
