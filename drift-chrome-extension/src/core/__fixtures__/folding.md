# Product Presentation: CGB-Home Compact Mechanical Folder

**Document Ref:** CGB-X2-DD-001

**Classification:** Engineering & Product Design Specification

**Power Requirements:** 0.0 kW (100% Kinetic / Manual Operation)

---

## Part 1: High-Level Product Presentation

*Executive Summary, Value Proposition, and User Experience Framework.*

### Executive Summary

The **CGB-Home Compact** is the world’s first household-scale, zero-electricity, fully automated laundry folding appliance. Designed to sit seamlessly on a standard laundry room countertop, the machine eliminates manual sorting, shaking, spreading, and folding. By replacing sensors, digital microcontrollers, and electronic servos with **deterministic clockwork kinematics and passive material physics**, the CGB-Home Compact delivers industrial-grade reliability, an infinite operational lifespan, and zero energy costs.

### Core Value Proposition

* **Zero-Electricity Automation:** Operates entirely independent of the electrical grid, eliminating standby power drain, cords, and battery degradation.
* **True Hands-Free Pipeline:** Users dump an unorganized basket of mixed laundry directly into the hopper. The machine automatically isolates, flattens, aligns, folds, and stacks the garments.
* **Appliance-Scale Footprint:** Features a skeletal, space-saving chassis that collapses down to an ultra-thin portfolio (~1.5 cm frame width when folded down) or fits permanently on a countertop with a footprint smaller than a standard microwave.
* **Textile-Agnostic Processing:** Passively adapts to varying fabric masses, weights, and friction profiles—processing everything from thin silk camisoles to heavy winter denim without jamming.

### User Interaction Workflow

```
[ 1. DUMP ] ──> Unsorted, tangled laundry basket dropped into the top hopper.
[ 2. CRANK ] ──> Smooth, low-effort actuation of the manual side handle.
[ 3. STACK ] ──> Perfectly folded, compressed garments accumulate in the bottom tray.

```

---

## Part 2: Low-Level Technical Specification

*Kinematic Subsystems, Mathematical Frameworks, and Structural Engineering Data.*

```
                 ===================================================
                   CGB-HOME COMPACT INTERNAL KINETIC BLOCK DIAGRAM
                 ===================================================

     +-----------------------+
     | Manual Recharge Crank | ──(Spine Shaft)──+
     +-----------------------+                  │
                                                ▼
  Step 1: Singulation ──► Step 2: Splaying ──► Step 3: Trigger ──► Step 4: Cascade Fold
  [Finned Roller Gate]    [Divergent Tracks]   [Balanced Sear]     [Momentum Flaps]
           ▲                                                              │
           └─────────────────── (Spring Rewind / Reset) ──────────────────┘

```

### 1. Subsystem Engineering Breakdowns

#### Step 1: Passive Singulation Module (Bulk Material Separation)

* **Mechanism:** Funnel-shaped gravity hopper interfacing with counter-rotating separation drums. The driving roller features 50A durometer polyurethane fins. The opposing pinch-gate roller is mounted to a counterweighted floating yoke.
* **Kinematic Logic:** Uses a thickness-dependent mechanical feedback loop. When a single garment passes, the gate remains in its baseline state. If a double-feed occurs, the excess fabric thickness forces the yoke outward, engaging a localized sprag clutch that instantly locks the pinch-gate roller, sliding the secondary item backward into the hopper.
* **Boundary Conditions:**

$$\mu_{\text{rubber-fabric}} F_{N, \text{gate}} > \mu_{\text{fabric-fabric}} F_{N, \text{fin}}$$



#### Step 2: Passive Orientation & Splaying Module (Dynamic Flattening)

* **Mechanism:** A 45° polished Polyoxymethylene (POM) gravity slide bounded by left and right diverging roller lanes set at a $\theta = 30^\circ$ outward angle.
* **Kinematic Logic:** The heavy core of the garment travels rapidly down the ultra-low-friction center track. The loose sleeves drape over the high-friction, outward-spinning splay rollers driven via polyurethane O-ring belts off the main spine shaft. This velocity differential creates a uniform lateral tension vector, flattening wrinkles and extending sleeves passively.
* **Torque Overload Protection:** To eliminate the risk of tearing delicate textiles, each splay shaft contains a spring-loaded brass friction clutch calibrated to slip precisely at:

$$\tau_{\text{slip}} = 0.125\text{ N}\cdot\text{m}$$



#### Step 3: Mechanical Cascade Initiation (Garment-Weight Trigger)

* **Mechanism:** Tapered V-notch structural collar alignment guide terminating at a counterbalanced, hairspring-loaded master sear.
* **Kinematic Logic:** The garment slides collar-first into the V-notch, aligning its geometric center plane ($X = 0$) to the machine's origin. The forward edge impacts the sear lever. When the sliding mass exceeds $0.15\text{ N}$ of force along the slope, the sear rotates, releasing the primary spring-loaded latch of the folding engine.

#### Step 4: Automated Sequential Fold Engine (Momentum Cascade)

* **Mechanism:** Three independent folding flaps constructed from skeletonized glass-filled polypropylene, actuated by pre-wound 17-7 PH stainless steel torsion springs.
* **Kinematic Logic:**
* **Flap 1 (Left Wing):** Sweeps through a rapid 110° arc, abruptly striking a heavy silicone rotary damper. The flap halts instantly, decoupling its drive spring via a one-way sprag bearing; the fabric sleeve continues moving via pure momentum to complete its fold over the shirt body.
* **Domino Chain Latch:** As Flap 1 returns to its home position via a lightweight return spring, its hinge pin strikes a mechanical rocker link that trips the latch for Flap 2 (Right Wing). Flap 2 repeats the cycle and subsequently fires Flap 3 (Bottom Hem Flap).



#### Step 5: Output Stacking & Kinetic Recharge

* **Mechanism:** Split bomb-bay trapdoor deck panels linked to a bottom accumulating tray with a self-sinking, spring-resisted stacking platform.
* **Kinematic Logic:** As Flap 3 reaches its peak terminal stroke, it hits a mechanical limit pin that opens the floor panels. The completely folded garment drops vertically into the storage bin. Turning the manual side handle one full rotation winds all three folding springs back onto their sears, closes the trapdoor, and advances the singulator for the next cycle.

---

### 2. Physical & Material Specifications Matrix

| Module / Component | Manufacturing Material | Surface Finish / Property | Engineering Function |
| --- | --- | --- | --- |
| **Chassis & Structural Frame** | Anodized Space-Grey Aluminum | Sandblasted, Matte | Torsional rigidity, ultra-light overall weight. |
| **Folding Decks** | Glass-Filled Polypropylene | Honeycomb Pattern | Minimizes mass moment of inertia ($I = 0.0072\text{ kg}\cdot\text{m}^2$). |
| **Deck Grip Elements** | Cobalt-Blue TPU (40A) | Directional Herringbone Ribs | Vector fabric anchoring and controlled drag. |
| **Drive Train Gears** | Molded Nylon 6-6 / Brass | Involute Profile (Self-Lubricating) | Dust-tolerant, grease-free kinematic transmission. |
| **Energy Storage Units** | 17-7 PH Stainless Steel | Shot-Peened | Torsion springs calibrated to $\tau = 0.375\text{ N}\cdot\text{m}$ at peak load. |
| **Kinematic Buffers** | High-Viscosity Silicone Fluid | Sealed Rotary Cartridge | Dissipates impact energy at 110° deceleration points. |

---

### 3. Reliability Engineering Constants

* **Mean Time Between Maintenance (MTBM):** 50,000 cycles (Requires simple visual inspection of mechanical linkages only; zero electrical components to fail).
* **Environmental Tolerances:** Operational range from 5% to 95% relative humidity; fully immune to laundry room steam, lint accumulation, and ambient heat variations.