'use strict';
// Block layout engine (v2, "engaging" design). Every block is measured with real font metrics, then all
// blocks on a slide are scaled together (never below the legibility floor in config; up to 1.3x when
// there is room) until they fit. If they still do not fit the slide is reported, never silently clipped.
// Block types: text, bullets, numbered (rows with coloured badges or icons), callout, table, cards,
// columns, tiles (icon cards), diagram, resource (built by build_deck.js).
const path = require('node:path');
const { heightIn, lineCount, widthIn } = require('./measure');
const { T, CFG, tint, shade, onColour } = require('./theme');
const { drawDiagram, frameOf } = require('./diagrams');
const { buildFigure, drawFigure, inkedFrame } = require('./figures');
const { keepTogether } = require('./typeset');
// TYPICAL_SCALE is inches per figure unit on a slide; it only sizes the text when the empty margins are estimated.
const TYPICAL_SCALE = 0.07;
const frameFor = b => (b.printFigure ? b.fig : b.fig && !b.fig.errors.length
  ? (b.fig.shapes ? inkedFrame(b.fig, TYPICAL_SCALE) : { w: b.fig.w, h: b.fig.h }) : frameOf(b.template));
const { measureColumns, drawColumns } = require('./vector_columns');
const { iconPath, parseIcon } = require('./icons');

const PRINT_FIGURES = {
  // Round J, Biology, Chemistry, Essential Mathematics and General Science (scripts/draw_round_j_other.py).
  mats_na_mg_o_cl: { width: 11, height: 2.9, alt: 'Four empty shell mats named sodium, magnesium, oxygen and chlorine, with three, three, two and three shells.' },
  mats_na_mg_al_si: { width: 11, height: 2.9, alt: 'Four empty shell mats named sodium, magnesium, aluminium and silicon, each with three shells.' },
  mats_cl_br_i: { width: 11, height: 3.1, alt: 'Three blank shell drawings named chlorine with three shells, bromine with four and iodine with five.' },
  na_cl_shell_frames: { width: 8, height: 4.2, alt: 'Starting frames: sodium atom shells and a blank ion frame on top; chlorine atom shells and a blank ion frame below.' },
  carbon_blank_and_lewis: { width: 9, height: 3, alt: 'A blank two-shell atom drawing beside an empty space for the Lewis symbol.' },
  lewis_na_cl_start: { width: 9, height: 2.1, alt: 'Starting atoms: sodium with one outer electron and chlorine with seven outer electrons.' },
  mg_atom_and_ion: { width: 7, height: 3.3, alt: 'Shell drawings of a magnesium atom, 2,8,2, and the magnesium 2 plus ion, 2,8, shown in brackets.' },
  periodic_g12hal: { width: 8, height: 3.9, alt: 'The first 20 elements with the Group 1 metals, Group 2 and the halogens shaded.' },
  periodic_lina_mgnear: { width: 5.76, height: 2.45, alt: 'The first 20 elements: lithium, sodium and potassium shaded orange; magnesium, neon and argon shaded blue.' },
  periodic_period3: { width: 8, height: 3.4, alt: 'The first 20 elements with Period 3, sodium to argon, shaded blue.' },
  periodic_period3_ps: { width: 8, height: 3.4, alt: 'The first 20 elements with Period 3 shaded blue and phosphorus and sulphur shaded orange.' },
  periodic_kca: { width: 8, height: 3.4, alt: 'The first 20 elements with potassium and calcium shaded.' },
  periodic_na_ar_blank: { width: 5.76, height: 2.45, alt: 'An outline of the first 20 places of the periodic table without symbols; the places of sodium and argon are shaded.' },
  periodic36_families: { width: 9.8, height: 3.9, alt: 'The first 36 elements with Groups I, II, VII and VIII and Period 3 shaded.' },
  periodic36_examples: { width: 9.8, height: 3.9, alt: 'The first 36 elements with the alkali metal, alkaline earth, halogen, noble gas and transition metal examples shaded.' },
  orbital_row_empty: { width: 8, height: 1.8, alt: 'Empty orbital boxes in a row: 1s, 2s, three 2p boxes and a 3s box.' },
  orbital_rows_cno: { width: 6, height: 3.6, alt: 'Orbital box diagrams for carbon, nitrogen and oxygen, one row each.' },
  gold_foil_paths: { width: 11, height: 3.2, alt: 'Alpha particles hit thin gold foil inside a ring screen: most pass straight through, a few deflect slightly and very few bounce back.' },
  dalton_sphere_wide: { width: 9, height: 2.7, alt: "Dalton's model: a solid sphere with nothing inside it." },
  reactivity_ladder: { width: 5.6, height: 4.4, alt: 'A ladder for cold-water reactivity with sodium at the top rung and empty rungs below; reactivity increases upwards.' },
  conductivity_solution: { width: 9, height: 4, alt: 'A battery and bulb in series with two carbon electrodes dipping into a solution in a beaker.' },
  yeast_two_tubes: { width: 11, height: 3.6, alt: 'Two set-ups: A, yeast and glucose with air space; B, yeast and glucose under a layer of oil. Each stoppered tube has a delivery tube into limewater.' },
  thermometer_bath_tube: { width: 10, height: 3.8, alt: 'A water bath at about 80 degrees Celsius with a thermometer whose bulb is held above the bottom, and an open test tube with sample beside it.' },
  yeast_thermometer_setup: { width: 11, height: 3.8, alt: 'A stoppered tube of yeast mix and a thermometer in a water bath, with a delivery tube from the yeast tube into water in a second beaker.' },
  red_cell_two_views: { width: 8, height: 3.2, alt: 'Red blood cell seen from the face, a disc with a paler centre, and from the side, a biconcave shape; membrane and cytoplasm labelled.' },
  sieve_tube_companion: { width: 9, height: 4.3, alt: 'Phloem: a sieve tube made of two elements joined at a sieve plate, beside companion cells with a nucleus and mitochondria inside.' },
  muscle_cell_labelled: { width: 7, height: 3, alt: 'A muscle cell with its striped fibres, several nuclei at the edge and mitochondria, with the cell membrane and mitochondria labelled.' },
  glucose_lunch: { width: 6.24, height: 3.12, alt: 'Blood glucose rises from 4.5 millimoles per litre to 8.0 at 60 minutes, then falls back to 4.5 by 180 minutes.' },
  biuret_five_tubes: { width: 11, height: 3, alt: 'Five labelled test tubes: bean paste, milk, nyama choma, ugali paste and a water control.' },
  five_samples_tubes: { width: 11, height: 3, alt: 'Five labelled test tubes: lemon juice, vinegar, water, baking soda solution and soap solution.' },
  six_samples_tubes: { width: 11, height: 3, alt: 'Six labelled test tubes: hydrochloric acid, ethanoic acid, sodium hydroxide, ammonia, lemon juice and vinegar.' },
  five_beakers_named: { width: 11, height: 2.7, alt: 'Five blank beakers named lemon juice pH 2.0, vinegar 2.8, water 7.0, baking soda solution 8.3 and soap solution 10.0.' },
  five_particle_boxes: { width: 10, height: 3.6, alt: 'Boxes for particle models: lemon juice, vinegar and pure water on top; baking soda and soap below, to be added later.' },
  soil_dishes: { width: 9, height: 2.6, alt: 'Two shallow dishes of soil, one before adding lime and one after.' },
  salt_two_dishes: { width: 9, height: 2.6, alt: 'Two shallow dishes side by side, ready for a salt exposure comparison.' },
  mg_cold_water_tube: { width: 6.48, height: 2.59, alt: 'A test tube of cold water with a dropper adding two drops of universal indicator, and a strip of cleaned magnesium ribbon beside it.' },
  ph_bars_reference: { width: 9, height: 4.2, alt: 'Bar chart of approximate pH: lemon juice 2, vinegar 2.8, water 7, baking soda solution 8.3 and soap solution 10, with a dashed line at pH 7.' },
  filtration_receiving: { width: 9, height: 3.6, alt: 'A filter funnel with filter paper standing in a receiving flask.' },
  filtration_filtrate: { width: 9, height: 3.6, alt: 'A filter funnel in a conical flask that holds the filtrate.' },
  balance_three_glasses: { width: 11, height: 3.2, alt: 'Three watch glasses of solid: B on a balance reading 2.00 grams, with A and C waiting beside it.' },
  wide_blank_frame: { width: 11, height: 2.7, alt: 'A blank frame for your own drawing.' },
  two_blank_frames: { width: 9, height: 3.4, alt: 'Two blank frames side by side for your drawings.' },
  nacl_before_after_frames: { width: 9, height: 3.4, alt: 'Two blank frames headed before and after.' },
  two_named_frames_h2o_o2: { width: 9, height: 3.4, alt: 'Two blank frames headed H2O and O2.' },
  two_named_frames_n2_i2: { width: 9, height: 3.4, alt: 'Two blank frames headed N2 and I2.' },
  axes_velocity_blank_values: { width: 8, height: 4, alt: 'Blank axes of velocity in metres per second against time in seconds, with room for positive and negative velocities.' },
  axes_two_blank_signed: { width: 8, height: 4, alt: 'Blank axes with room for positive and negative values.' },
  axes_displacement_distance: { width: 9, height: 3.6, alt: 'Blank axes: displacement up and distance in metres across.' },
  axes_displacement_time: { width: 9, height: 3.6, alt: 'Blank axes: displacement up and time in seconds across.' },
  axes_two_repeat: { width: 11, height: 2.8, alt: 'Two pairs of blank axes: displacement against distance, and displacement against time.' },
  axes_speed_height: { width: 11, height: 2.9, alt: 'Two pairs of blank axes, D and N: height against sound speed.' },
  activation_energy_paths: { width: 9, height: 4.2, alt: 'Energy against progress of reaction: the catalysed path has a lower peak and a smaller activation energy than the uncatalysed path.' },
  corner_plan_blank: { width: 9, height: 3.4, alt: 'Plan view of a corner made by two walls, with open space for the source and wavefronts.' },
  echo_wall_plan: { width: 10, height: 2.6, alt: 'A clapping person, both source and listener, facing a reflecting wall.' },
  normal_two_angles: { width: 9, height: 3.4, alt: 'A ray meeting a surface, with the angle from the surface and the angle from the dashed normal marked separately.' },
  reflection_light_sound: { width: 11, height: 3.2, alt: 'Left, a light ray reflecting from a mirror; right, sound from a source reflecting from a hard wall to a listener; the two angles from the normal are marked with question marks.' },
  gap_wavefronts_start: { width: 7, height: 4.2, alt: 'Straight wavefronts moving towards a barrier with a gap; the wavelength and the gap width are to be written in.' },
  corner_wall_plan_blank: { width: 11, height: 3, alt: 'Plan view: a hard wall at the back, a three-sided corner wall in the middle, and two points on either side of it.' },
  domains_two_states: { width: 11, height: 3, alt: 'Domain arrows in a soft iron bar: pointing many ways on the left, mostly aligned on the right, under an applied field arrow.' },
  induced_poles: { width: 11, height: 2.3, alt: 'A bar magnet on the left with its north pole facing a soft iron bar across a gap; an arrow shows the field direction.' },
  magnet_into_coil: { width: 11, height: 3, alt: 'A bar magnet moving in and out of a coil of several turns joined to a meter.' },
  moment_case_a: { width: 11, height: 3, alt: 'Case A: a position axis with the pivot O at zero and a 10 newton force acting downward at plus 0.24 metres.' },
  force_pair_case_b: { width: 11, height: 3.6, alt: 'Case B: 5 newtons down at minus 0.30 metres and 5 newtons up at plus 0.10 metres; pivots O at zero and P at minus 0.50 metres.' },
  bar_balance_case_d: { width: 11, height: 3.6, alt: 'Case D: a bar on a pivot O with 2 newtons down at minus 0.25 metres, force F down at plus 0.10 metres and an upward reaction R at the pivot.' },
  two_down_forces: { width: 4.8, height: 1.68, alt: 'A bar on a pivot O with a 4 newton force down at minus 0.20 metres (B) and another at plus 0.20 metres (A).' },
  positions_abco: { width: 11, height: 1.9, alt: 'A position axis with B at minus 0.20 metres, pivot O at zero, A at plus 0.20 and C at plus 0.40 metres.' },
  positions_dboac: { width: 11, height: 1.9, alt: 'A position axis with D at minus 0.40 metres, B at minus 0.20, pivot O at zero, A at plus 0.20 and C at plus 0.40 metres.' },
  mirror_marker_plan: { width: 4.75, height: 2.74, alt: 'View from above: a marker joined to an upright mirror by a line at right angles, the object distance.' },
  both_signs_images: { width: 6.6, height: 5, alt: 'Triangle ABC, its reflection A prime B prime C prime in the x-axis, and the dashed triangle with both signs changed.' },
  cuboid_lwh: { width: 8, height: 3.6, alt: 'A cuboid with its length, width and height named beside the matching edges.' },
  parallelogram_s_theta: { width: 7, height: 3.6, alt: 'Parallelogram ABCD with all sides s, angle theta at A and the perpendicular height h from D to H on AB.' },
  same_angle_two_radii: { width: 9, height: 3.6, alt: 'Two sectors with the same central angle theta: radius r in the small circle and radius kr in the large circle.' },
  rect_pyramid_sf3: { width: 7.6, height: 4.3, alt: 'Right rectangular pyramid with base 8 by 6, apex P above the base centre O, and M and N the midpoints of the two base edges.' },
  net_start_8_by_6: { width: 9, height: 3.6, alt: 'An 8 by 6 rectangular base with four tips, one beyond each edge, for completing the net of a pyramid.' },
  hemisphere_surfaces: { width: 8, height: 3.4, alt: 'A hemisphere with its curved surface and its flat circular base labelled, and the radius r.' },
  thick_bowl_and_dome: { width: 9, height: 3.2, alt: 'Section of a thick bowl with outer radius R and inner radius r, beside a thin dome with a single radius r.' },
  sf7_net_start: { width: 6, height: 4.4, alt: 'Starting net of a square frustum: the base square, two side faces, the top square, the face height and a right angle.' },
  closed_open_sections: { width: 11, height: 3, alt: 'Sections of a closed model with top disk, lateral surface and base disk, and of an open-top model with lateral surface and base disk.' },
  walls_dimension_section: { width: 9, height: 4.3, alt: 'Section of a thick-walled tank with A outer length, B internal length, C outer height, D internal height, E wall thickness, F freeboard and a dashed fill level.' },
  cones_full_half: { width: 7, height: 4.2, alt: 'Two cones: radius r and height h, and a half-size cone with radius r over 2 and height h over 2.' },
  frustum_nets_k: { width: 7.6, height: 4.4, alt: 'A small annular sector net and trapezium face with their edges named, and copies enlarged by the length scale factor k.' },
  survey_up_down: { width: 6.6, height: 4.4, alt: 'An eye point with a sight line up to the top of a target and another down to its base, a dashed horizontal between them, and two angles to name.' },
  survey_up_down_named: { width: 6.6, height: 4.4, alt: 'Observer E sighting up to U and down to D, with M level with the eye and G and F on the level floor.' },
  elevation_depression_named: { width: 5.78, height: 3.91, alt: 'Observer O with a horizontal line to H, sight lines up to U and down to D, elevation and depression angles, and the sides named for each triangle.' },
  survey_start_target: { width: 6.6, height: 3.8, alt: "Level ground, an upright target and a dashed horizontal baseline at the observer's eye level." },
  pole_on_level_ground: { width: 11, height: 2.9, alt: 'A pole standing upright on level ground, with space for the observer and sight line.' },
  clinometer_90: { width: 10.6, height: 3.9, alt: 'Clinometer at eye level: a sight tube on the straight edge, a scale from 0 at the rear to 180, and a plumb line reading 90 degrees.' },
  clinometer_elevation: { width: 6.6, height: 4.4, alt: 'A clinometer tilted up: the plumb line reads r on the scale and the sighting angle is 90 degrees minus r.' },
  triangle_abc_sides: { width: 9, height: 3.2, alt: 'A triangle with its sides named a, b and c.' },
  centre_or_not: { width: 6, height: 3.8, alt: 'A circle with a sector-like shape drawn from a point that is not the centre; its radius and central angle are queried.' },
  milky_three_tubes: { width: 10, height: 3.4, alt: 'Three tubes in a rack: a cloudy white process blank, a cloudy white oil standard and an unknown whose appearance is not shown.' },
  saliva_tubes_bath: { width: 10, height: 3.4, alt: 'Tubes A and B, each holding a starch and saliva mixture, standing in a water bath at about 37 degrees Celsius.' },
  benedict_tubes_bath: { width: 10, height: 3.4, alt: 'Sample tubes A and B, each with a blue mixture, standing in a hot water bath.' },
  dcpip_end_point: { width: 9, height: 3.4, alt: 'Two tubes: a blue liquid at the start, and a colourless liquid at the end point.' },
  micrometer_field: { width: 9, height: 3.5, alt: 'Two circular fields of view of 1.8 millimetres: a ruler across the first and six equal cells across the second.' },
  cheek_cells_labelled: { width: 8.6, height: 4, alt: 'Drawing of animal epithelial cells with the cell membrane, cytoplasm and nucleus labelled.' },
  nerve_cell_labelled: { width: 10.6, height: 4, alt: 'Drawing of a nerve cell with the dendrites, cell body, nucleus, axon, myelin sheath and axon terminals labelled.' },
  neutrophil_labelled: { width: 7, height: 4.2, alt: 'Drawing of a neutrophil with a lobed nucleus, granules inside the cytoplasm and the cell membrane labelled.' },
  root_hair_labelled: { width: 6.08, height: 3.44, alt: 'Drawing of a root hair cell in soil with the root hair, cell wall, cytoplasm, vacuole and nucleus labelled.' },
  factor_axes_blank: { width: 7, height: 4.3, alt: 'Blank axes: your factor along the bottom and foam height in centimetres up the side.' },
  blank_grid_axes: { width: 7, height: 4.3, alt: 'Blank grid with two unlabelled axes for plotting your own results.' },
  glucose_curve: { width: 6.24, height: 3.43, alt: 'Blood glucose rises from 4.5 to 8.0 millimoles per litre by 60 minutes, then falls to 4.5 by 180 minutes, between fasting limits of 4.0 and 5.5.' },
  recovery_heart_rate: { width: 8.4, height: 4.3, alt: 'Heart rate 172 beats per minute at the finish and 100 at four minutes; a dashed line marks the resting rate of 37.' },
  yeast_water_bath: { width: 10.6, height: 3.9, alt: 'A stoppered flask of yeast mixture standing in a water bath that is higher than the mixture, with a delivery tube into a beaker of water.' },
  gas_over_water: { width: 10.6, height: 4, alt: 'A stoppered flask of slurry with a delivery tube passing under water into an inverted jar full of water standing in a trough.' },
  leaf_section_and_pore: { width: 11, height: 3.6, alt: 'Left, an unlabelled cross-section of a leaf with a pore in the lower surface. Right, a surface view of the pore with a guard cell and the stoma labelled.' },
  amoeba_and_leg: { width: 11, height: 3.5, alt: 'An amoeba about 0.1 millimetres across, and a leg where oxygen would travel several centimetres from the skin to muscle cells.' },
  double_circulation_blank: { width: 6.89, height: 3.53, alt: 'Blank circulation route: lungs above, a four-chambered heart in the middle and body tissues below, with vessels and chambers to name.' },
  dalton_and_new_model: { width: 9, height: 3, alt: "Dalton's solid sphere beside an empty frame for your revised model." },
  orbital_ladder: { width: 5.2, height: 4.5, alt: 'Orbital energy ladder with empty boxes: 1s lowest, then 2s, three 2p boxes and 3s highest, each named at the left.' },
  helium_orbital: { width: 6, height: 4.4, alt: 'Helium atom drawing: a small nucleus inside a round electron cloud, and a 1s box holding two opposite arrows.' },
  oxidation_ladder: { width: 3.6, height: 4.5, alt: 'Upright oxidation number scale from minus 3 at the bottom to plus 7 at the top.' },
  periodic_first20_ions: { width: 8, height: 3.4, alt: 'The first 20 elements in groups and periods; elements with ion examples are shaded green.' },
  periodic_first20_numbers: { width: 8, height: 3.4, alt: 'The first 20 elements with their atomic numbers, in groups and periods.' },
  periodic_first20_families: { width: 8, height: 4.3, alt: 'The first 20 elements shaded by family: alkali metals, alkaline earth metals, halogens, noble gases and others.' },
  periodic_first20_groups: { width: 8, height: 3.9, alt: 'The first 20 elements with Groups 1, 2 and 18 shaded.' },
  periodic_first36_focus: { width: 9.8, height: 4, alt: 'The first 36 elements with Groups I, II, VII, VIII and Period 3 shaded, and the focus elements outlined in black.' },
  water_three_molecules: { width: 11, height: 2.6, alt: 'Three bent water molecules with dashed lines from a hydrogen of one molecule to the oxygen of the next.' },
  two_hcl: { width: 10, height: 1.7, alt: 'Two hydrogen chloride molecules with partial charges, joined by a dashed line between the chlorine of one and the hydrogen of the next.' },
  silicon_tetrahedron: { width: 5, height: 4.55, alt: 'One silicon atom bonded to four others in a tetrahedron: two bonds in the plane of the page, one towards you and one away.' },
  silica_flattened: { width: 10, height: 3.7, alt: 'Flattened drawing of the silicon dioxide network: each silicon atom has four oxygen atoms and each oxygen atom links two silicon atoms.' },
  period3_melting_axes: { width: 6.08, height: 3.5, alt: 'Blank graph for melting point from minus 200 to 1500 degrees Celsius against atomic number 11 to 18.' },
  silver_chloride_tube: { width: 6.5, height: 4.2, alt: 'A test tube with a clear liquid above a white solid, silver chloride, shown against a dark card.' },
  solubility_tube: { width: 7, height: 3.2, alt: 'A labelled test tube holding water with white sodium chloride crystals at the bottom, before shaking.' },
  indicator_prediction_boxes: { width: 9, height: 1.45, alt: 'Five empty boxes to predict the indicator colour: lemon juice, vinegar, water, baking soda and soap.' },
  cuo_before_mixing: { width: 7.2, height: 2.09, alt: 'A beaker of black copper two oxide powder beside a measuring cylinder of dilute sulphuric acid, before mixing.' },
  cuo_warming: { width: 7.4, height: 4.4, alt: 'A beaker of dilute sulphuric acid and black copper two oxide powder warmed on a gauze over a burner and stirred with a glass rod.' },
  evaporating_dish: { width: 9, height: 3.6, alt: 'An evaporating dish holding the filtrate, on a gauze and tripod over a gentle burner flame.' },
  mirror_line_grid: { width: 5.94, height: 4.23, alt: 'Blank coordinate grid from minus 5 to 7 with the mirror line x equals 1 drawn and labelled, apart from the y-axis.' },
  road_mirrors: { width: 11, height: 3.4, alt: 'Two views from above: a car on a road seen in a flat mirror and in a curved mirror, each from a marked viewing position.' },
  similar_triangles_2x: { width: 10, height: 3.6, alt: 'Right-angled triangle with sides x, y and z, and a second triangle with sides 2x, 2y and 2z; the angle theta is marked in both.' },
  clinometer_level: { width: 10.6, height: 3.6, alt: 'Side view of a clinometer held level: a sight tube pointed at a fixed target, a protractor scale below it and a weighted string crossing the scale.' },
  circle_chord_and_sector: { width: 6.19, height: 2.52, alt: 'Left, a circle with a chord cutting off a hatched segment. Right, a circle with two radii enclosing the angle theta at the centre.' },
  cone_cylinder_r3h4: { width: 9, height: 3.9, alt: 'Sections through a cone and a cylinder, each with radius 3 centimetres and height 4 centimetres; the cone has slant height 5 centimetres.' },
  cone_sector_and_base: { width: 8.6, height: 3.6, alt: 'A sector with radius l, the net of the curved surface of a cone, beside a base circle of radius r.' },
  pyramid_net_and_height: { width: 6.19, height: 3.02, alt: 'Net of a rectangular pyramid with face heights l1 and l2, beside a right-angled triangle with the vertical height h and face height l1.' },
  frustum_sector_and_disks: { width: 10.6, height: 3.3, alt: 'The curved piece of a frustum with slant height l, a top disk of radius r1 and a bottom disk of radius r2.' },
  pyramid_two_heights: { width: 5.95, height: 3.91, alt: 'Square pyramid with the vertical height h from the apex to the base centre O and the face height l from the apex to the midpoint M of a base edge.' },
  frustum_pyramid_heights: { width: 7.6, height: 4.3, alt: 'Square frustum with the slant face height drawn on the front face and the vertical height dashed inside the solid.' },
  emulsion_two_tubes: { width: 10, height: 3.3, alt: 'Two test tubes side by side: the sample with 2 cubic centimetres of ethanol, and 2 cubic centimetres of cold water kept separate.' },
  limewater_gas_test: { width: 10.6, height: 3.8, alt: 'A stoppered tube of vinegar and baking soda with a delivery tube into limewater, and a separate tube of water and baking soda.' },
  half_annulus_and_disks: { width: 8.48, height: 2.8, alt: 'A half-annulus with its outer arc, inner arc and slant length named, beside a larger top disk of radius R and a smaller bottom disk of radius r.' },
  frustum_net_and_lid: { width: 8.4, height: 4.6, alt: 'Net of a square frustum: a square base of side b with four trapezium sides of top edge a and slant height l, and a loose square lid of side a.' },
  sphere_three_diameters: { width: 6.6, height: 4.6, alt: 'A sphere with three diameters at right angles, d1 across, d2 up and d3 front to back, above a centimetre ruler.' },
  cone_cylinder_lengths: { width: 9.4, height: 3.6, alt: 'Sections through a cone and a cylinder marking the radius r, vertical height h and, on the cone, the slant height l.' },
  cylinder_cone_same_base: { width: 8, height: 4.5, alt: 'A cylinder section and a cone section with equal radius r and vertical height h, each above its circular base of area pi r squared.' },
  square_frustum_vc: { width: 7, height: 4.6, alt: 'Square frustum with bottom side a, top side b, vertical height h and slant face height s; dashed edges extend to the apex of the parent pyramid.' },
  cone_nets_full_half: { width: 11, height: 3.6, alt: 'A full-size cone net, a half-size cone net, and a section through a cone showing radius r, height h and slant height l.' },
  square_pyramid_net_and_solid: { width: 9.6, height: 3.9, alt: 'Net of a square pyramid with base side a and face height l, beside the assembled pyramid with its vertical height h dashed inside.' },
  cone_section_frustum: { width: 6.6, height: 4.4, alt: 'Section of a cone of height H and base radius R, cut to remove a top cone of height T and radius r.' },
  paper_strip_rise: { width: 8, height: 4.4, alt: 'A paper strip held in a beaker of water beside a ruler; the rise is measured from the start line up to the wet front.' },
  dg6_three_tubes: { width: 9, height: 3.8, alt: 'Three labelled test tubes in a rack before iodine is added: water blank B, starch control P and unknown U.' },
  biuret_three_tubes: { width: 9, height: 3.8, alt: 'Three separate portions in a rack before the test: water blank, protein standard and a cloudy food sample.' },
  respiration_two_stages: { width: 11, height: 3.3, alt: 'Glucose passes through stage A to pyruvate, which passes through stage B to carbon dioxide and water; ATP is made at both stages and oxygen is used at B.' },
  ph_scale_indicator: { width: 11, height: 2.3, alt: 'pH scale from 0 to 14: below 7 is acidic, exactly 7 is neutral and above 7 is basic.' },
  tf1_three_forces: { width: 11, height: 3.2, alt: 'Three cases about a pivot O: A, a force at right angles at the end of the arm; B, a force pointing along the arm towards O; C, a force whose line of action is at an angle to the arm.' },
  couple_on_beam: { width: 8, height: 3.9, alt: 'A beam with two equal and opposite parallel forces F a distance d apart, and a reference point P between them.' },
  couple_tf7: { width: 8, height: 3.9, alt: 'A beam with two opposite parallel forces of 6 newtons, 0.40 metres apart.' },
  low_drop_setup: { width: 8.6, height: 4.4, alt: 'A soft object held no higher than 0.50 metres beside an upright height scale, above a soft catch zone, with a marked place for the observer.' },
  longitudinal_wave_lines: { width: 11, height: 2.9, alt: 'Upright lines evenly drawn, bunched at compressions and spread at rarefactions, with the direction of travel.' },
  boundary_angled_start: { width: 6.4, height: 4.4, alt: 'An upright boundary line crossed by a horizontal dashed normal.' },
  sound_two_paths_plan: { width: 6, height: 3.3, alt: 'Plan view: a source and a listener on opposite sides of a corner wall that blocks the straight line between them, with a hard wall beyond.' },
  stroking_one_way: { width: 9, height: 3.6, alt: 'A bar magnet held at a slant with its north end touching a soft iron bar, and an arrow showing the stroke from left to right.' },
  domain_three_bars: { width: 11, height: 3.3, alt: 'Three bars of magnetic domains. The first two have an outside field, the last two are being hammered; domain arrows are aligned in the first two and mixed in the third.' },
  gem5_four_setups: { width: 11, height: 4, alt: 'Four setups. A: magnet at rest beside a coil joined to a galvanometer. B: magnet moving into the coil. C: a straight wire moved between two poles. D: two coils at rest, one with a switch and cell, one with a galvanometer.' },
  open_wire_closed_path: { width: 11, height: 3.6, alt: 'A wire between north and south poles moved upwards: on the left its ends are open, on the right it is joined in a closed path through a galvanometer.' },
  circle_angles: { height: 3.85, alt: 'Overlapping circles with the chord PQ and a marked central angle at each centre.' },
  equal_circle_angles: { height: 3.85, alt: 'Two equal overlapping circles with common chord PQ, right angle at M and angle MAP.' },
  stool_lid: { height: 3.72, alt: 'Blank stool profile with five tally zones to the left and a separate irregular lid.' },
  cone_sections: { height: 3.65, alt: 'Frustum section with its two labelled diameters, height and slant height, and the corresponding circular ends.' },
  frustum_net: { height: 3.43, alt: 'A smooth annular sector with the missing slant length marked and two matching disks.' },
  half_annulus: { height: 3.43, alt: 'A half-annulus and two unequal disks with the corresponding arcs and radii labelled.' },
  shell_comparison: { height: 3, alt: 'Chlorine and iodine electron shells with arrows for the incoming electron.' },
  reflection_pairs: { height: 3.8, alt: 'Three pairs for comparison, two pairs of triangles and one pair of circles.' },
  wire_between_poles: { height: 3.7, alt: 'Two circuits showing the different lengths of active wire between magnet poles.' },
  similar_solids: { height: 4.48, alt: 'Two cylinders, two cubes and two cones with their labelled dimensions.' },
  kenya_flag: { width: 9, height: 6, alt: 'National flag of Kenya: black, red and green bands, white stripes, a shield and two crossed spears.' },
  clinometer: { height: 3.8, alt: 'Clinometer with a sight tube, protractor scale, centre pivot and vertical plumb line.' },
  lever_couple: { height: 3.5, alt: 'Two separate beams, one with a single off-centre force and one with a couple.' },
  size_ladder: { height: 4.7, alt: 'Logarithmic scale in micrometres marking cell sizes and membrane thickness.' },
  pyramid_starter: { height: 3.5, alt: 'An eight by six rectangular base with four unfinished triangular faces.' },
  SF2: { height: 4.3, alt: 'The SF2 net of a square pyramid, with a 4 cm base side and a 3 cm slant height.' },
  signed_tiles_108: { width: 11.6, height: 3.9, alt: 'One x squared tile, three x strips and 108 shaded negative unit squares.' },
  reflection_pairs_wide: { width: 11.6, height: 2.7, alt: 'Three pairs for comparison, two pairs of triangles and one pair of circles.' },
  similar_solids_wide: { width: 12.4, height: 4.25, alt: 'Two cylinders, two cubes and two cones with their labelled dimensions.' },
  regular_polygon_angles: { width: 11.6, height: 3.3, alt: 'Equilateral triangle, square and regular hexagon with their central angles marked.' },
  regular_polygon_apothems: { width: 11.6, height: 3.7, alt: 'Regular heptagon, nonagon and decagon with side, apothem and central angle marked.' },
  race_course_40m: { width: 11.6, height: 3.3, alt: 'A straight 40 metre course marked every 10 metres, with the places of the runner, recorder and timekeepers.' },
  marathon_splits: { width: 11.8, height: 2.6, alt: 'Marathon course marked every 5 kilometres with the split average speed for each interval.' },
  sgr_legs: { width: 7.4, height: 4.6, alt: 'Displacement-time graph of the Madaraka Express with each station named at its point.' },
  thika_long_stretch: { width: 11.8, height: 2.6, alt: 'Road strip with 21 crossing points, the long stretch from 1,550 m to 6,800 m and the school gate.' },
  gap_mean_line: { width: 11.8, height: 2.6, alt: 'Six gap classes with closed lower ends and open upper ends, their counts and the mean at 400 metres.' },
  tree_road_start: { width: 10, height: 3, alt: 'First split of a tree: undesignated 3/5 and designated 2/5.' },
  tree_road_paths: { width: 11.6, height: 4.3, alt: 'Two-stage probability tree with the four path probabilities.' },
  tree_trips_blank: { width: 11.6, height: 4.3, alt: 'Blank two-stage tree with question marks for the outcomes and probabilities.' },
  cone_cylinder_pours: { width: 11.6, height: 3.4, alt: 'Sections of a cone and its matching cylinder, showing that three cone-fuls fill the cylinder.' },
  turkana_cones: { width: 11.6, height: 3.6, alt: 'Sections of the full cone, the removed tip and the remaining frustum.' },
  matatu_gaps: { width: 11.6, height: 3.4, alt: 'A matatu, a bus 0.5 kilometres ahead and an oncoming car 3 kilometres ahead, with their speeds and directions.' },
  phys_nz_axes: { width: 8, height: 4.8, alt: 'Plotting grid of neutron number against proton number with the dashed line N = Z.' },
  phys_periodic36: { width: 11, height: 3.9, alt: 'The first 36 elements of the periodic table with their atomic numbers.' },
  phys_tomato_pair: { width: 11, height: 3.6, alt: 'Two tomato outlines for drawing knife edges on.' },
  phys_rope_sections: { width: 11, height: 3.4, alt: 'Two blank boxes labelled new rope and old rope.' },
  phys_lake_depths: { width: 9, height: 5, alt: 'A lake cross-section with depths of 10 m, 20 m and 40 m.' },
  phys_water_column: { width: 8, height: 5, alt: 'A column of water 10 m deep on a base of 1 square metre.' },
  phys_dam_wall: { width: 10, height: 4.6, alt: 'A dam wall thicker at the base, with 100 kPa at 10 m and 300 kPa at 30 m.' },
  phys_pencil_test: { width: 8, height: 5, alt: 'A sample between two pencils with a plastic cup, a ruler and a 50 g mass.' },
  phys_rope_curves: { width: 8.6, height: 5, alt: 'Force against extension for a new rope A and an older rope B that snaps.' },
  phys_spring_4cm: { width: 7, height: 5, alt: 'A spring stretched 4 cm below its unloaded position by a 1 N load.' },
  phys_two_rope_axes: { width: 11, height: 3.6, alt: 'Two blank sets of axes of force against extension, for rope A and rope B.' },
  phys_model_stress_strain: { width: 8.6, height: 5, alt: 'A model stress-strain curve with four points marked.' },
  phys_energy_axes: { width: 7, height: 5, alt: 'Blank axes of energy against extension.' },
  phys_rod_graph: { width: 8, height: 5, alt: 'Length change against temperature change with the points at zero and at 80 K.' },
  phys_expansion_shapes: { width: 11, height: 3.8, alt: 'A square plate, a cube and a plate with a round hole.' },
  phys_beam_balance: { width: 11, height: 3.8, alt: 'Metre rules on pencil pivots with masses at measured distances.' },
  phys_stool_moment: { width: 8, height: 5, alt: 'A sufuria weighing 30 N on a stool, 0.2 m from the pivot leg.' },
  phys_spanners: { width: 11, height: 4, alt: 'A short and a long spanner on nuts, each pushed at its end.' },
  phys_wheel_couple: { width: 10, height: 4.2, alt: 'A wheel with one push, and a wheel with two equal opposite forces one diameter apart.' },
  phys_towers: { width: 9, height: 4.6, alt: 'A low wide tower A and a tall narrow tower B, each with a 500 g load.' },
  phys_stool_feet_two: { width: 11, height: 4.3, alt: 'Two three-legged stools loaded at the centre and at a corner, with their feet seen from above.' },
  phys_stool_feet_model: { width: 12, height: 2.9, alt: 'A stool alone and with a jerrycan, and their feet seen from above.' },
  phys_bag_rule: { width: 11, height: 3.8, alt: 'A metre rule on a pencil pivot with a bean bag on each side.' },
  phys_two_balances: { width: 10, height: 5.2, alt: 'A metre rule hung from two spring balances with a load at 30 cm.' },
  phys_stool_widths: { width: 10, height: 4, alt: 'A narrow stool and a wider stool, each with a jerrycan at the edge.' },
  phys_footbridge: { width: 12, height: 3.4, alt: 'A 4 m plank footbridge with a man of 600 N and the plank weight of 200 N.' },
  phys_clay_boxes: { width: 7, height: 5, alt: 'Two tall boxes with clay near the top and at the base.' },
  phys_tilt_setup: { width: 11, height: 4.5, alt: 'A box on a tilted surface and three footprints seen from above.' },
  phys_ring_pulls: { width: 7, height: 5.2, alt: 'A grid with pulls of 3 N east and 4 N north.' },
  phys_rope_pull_grid: { width: 8.6, height: 5.35, alt: 'A grid with a 40 N pull at 30 degrees above horizontal.' },
  phys_stool_insets: { width: 11, height: 3.9, alt: 'A stool with a jerrycan beside two blank inset boxes.' },
  phys_cg_pair: { width: 11, height: 4, alt: 'Combined centres of gravity above a base of support and above a support edge.' },
  phys_seesaw: { width: 9, height: 4.4, alt: 'A see-saw with 300 N at 1.2 m and 400 N at distance d.' },
  phys_jerrycan_moments: { width: 9, height: 5, alt: 'A stool of 50 N and a jerrycan of 200 N on either side of the pivot leg.' },
  phys_pulley_fixed_200: { width: 8, height: 4.6, alt: 'One fixed pulley with a 200 N load and 200 N effort.' },
  phys_crowbar: { width: 11, height: 4, alt: 'A lever with a 400 N load 0.3 m and a 125 N effort 1.2 m from the fulcrum.' },
  phys_lever_rule: { width: 11, height: 4, alt: 'A lever with a 2 N load 10 cm and a 0.55 N effort 40 cm from the fulcrum.' },
  phys_bars_tmb: { width: 11, height: 3.8, alt: 'Three blank energy bar axes for top, middle and bottom.' },
  phys_bars_840: { width: 11, height: 3.8, alt: 'Three blank energy bar axes for 8 m, 4 m and 0 m.' },
  phys_well_model_heights: { width: 9, height: 5, alt: 'A well outline with heights from 0 m to 8 m and a box for a pendulum inset.' },
  phys_bucket_inset: { width: 9, height: 4.4, alt: 'A bucket in a well beside an empty box for the bucket going down.' },
  phys_well_model_pulleys: { width: 8.6, height: 5, alt: 'A two-pulley well with a box for a maize sack inset.' },
  phys_pull_sack: { width: 11, height: 3.8, alt: 'A 5 kg sand sack pulled along 5 m by a spring balance, with a timer.' },
  phys_block_slide: { width: 9, height: 4.4, alt: 'A block on a smooth slope leading to a rough floor.' },
  phys_machine_family: { width: 11, height: 4, alt: 'Eight blank boxes round a centre box for the Kitui pulley system.' },
  phys_clap_marks: { width: 11, height: 3.4, alt: 'A line from Wanjiru to Otieno with clap marks at 0 s, 1 s and 2 s.' },
  phys_fm_waves: { width: 11, height: 3.6, alt: 'A carrier wave, a voice signal and the frequency-modulated wave.' },
  phys_cliff_wanjiru: { width: 11, height: 3.8, alt: 'Wanjiru 85 m from a cliff.' },
  phys_cliff_learner: { width: 11, height: 3.8, alt: 'A learner facing a cliff.' },
  phys_cliff_learner_85: { width: 11, height: 3.8, alt: 'A learner 85 m from a cliff face.' },
  phys_cliff_ray_plain: { width: 7.4, height: 5.2, alt: 'A sound ray meeting a cliff, with the normal.' },
  phys_cliff_ray_40: { width: 7.4, height: 5.2, alt: 'A sound ray meeting a cliff at 40 degrees to the normal.' },
  phys_cliff_ray_surface30: { width: 7.4, height: 5.2, alt: 'A sound ray meeting a cliff at 30 degrees to the cliff surface.' },
  phys_ripple_barrier: { width: 11, height: 3.8, alt: 'Straight wavefronts reflecting from a barrier in two positions.' },
  phys_wall_setup: { width: 10, height: 3.8, alt: 'Plan view of a marked line 50 m from a long stone wall.' },
  phys_refraction_station: { width: 11, height: 4.4, alt: 'A torch, slit card, glass block, water container and protractor seen from above.' },
  phys_convex_trace: { width: 11, height: 4, alt: 'Two parallel rays reaching a convex lens.' },
  phys_concave_trace: { width: 11, height: 4, alt: 'Two parallel rays reaching a concave lens.' },
  phys_focus_window: { width: 11, height: 3.8, alt: 'A distant window, a hand lens and a paper screen.' },
  phys_boundary_inset: { width: 11, height: 3.8, alt: 'An incoming ray at a boundary beside a blank inset box.' },
  phys_doorways_two: { width: 11, height: 4, alt: 'Sound and light approaching gaps 1.0 m wide.' },
  phys_edge_diffraction: { width: 10, height: 4.9, alt: 'Wavefronts curving behind the edge of a barrier.' },
  phys_doorways_three: { width: 11, height: 3.6, alt: 'Three gaps 1.0 m wide for three wavelengths.' },
  phys_spreading_three: { width: 11, height: 3.8, alt: 'Waves spreading little through a wide gap and strongly through a narrow one.' },
  phys_doorway_compare: { width: 11, height: 4, alt: 'Sound spreading through a doorway while light goes almost straight.' },
  phys_superpose: { width: 8.6, height: 4.4, alt: 'Two equal waves in step and their larger sum.' },
  phys_hall: { width: 9, height: 5, alt: 'A hall with a voice 12 m from the far wall and a listener.' },
  phys_string_rest: { width: 8.6, height: 4.6, alt: 'A string of 0.60 m fixed at both ends.' },
  phys_rope_tube_setup: { width: 11, height: 4, alt: 'A rope fixed at one end and a water tube under a 500 Hz tuning fork.' },
  phys_harmonics: { width: 8.6, height: 5, alt: 'Stationary wave patterns at f, 2f and 3f.' },
  phys_standing_sum: { width: 8, height: 5, alt: 'An incident wave, a reflected wave and their sum at a fixed end.' },
  phys_tube_modes: { width: 10, height: 4.6, alt: 'Air patterns in an open tube and in tubes closed by water.' },
  phys_barriers_predict: { width: 11, height: 3.8, alt: 'Pitchblende, paper, an aluminium plate, a lead block and film.' },
  phys_penetration: { width: 11, height: 3.6, alt: 'Alpha stopped by paper, beta by aluminium and gamma weakened by thick lead.' },
  phys_field_electric: { width: 7.6, height: 4.9, alt: 'A beam splitting into three paths between a negative and a positive plate.' },
  phys_field_magnetic: { width: 7.6, height: 4.9, alt: 'A beam splitting into three paths in a magnetic field into the page.' },
  phys_nz_u238: { width: 7, height: 5.2, alt: 'A grid of neutron number against proton number with U-238 plotted.' },
  phys_nz_plot_two: { width: 7, height: 5.2, alt: 'A wider grid of neutron number against proton number with U-238 plotted.' },
  phys_decay_one: { width: 11, height: 3.6, alt: 'The decay chain from U-238 to Po-218 with unlabelled arrows.' },
  phys_decay_two: { width: 11, height: 3.6, alt: 'The decay chain from Po-218 to Pb-206 with unlabelled arrows.' },
  phys_rock_chain: { width: 11, height: 3.6, alt: 'A starting chain of five boxes from an unstable nucleus.' },
  phys_rods_setup: { width: 11, height: 4, alt: 'A polythene strip on a thread, a perspex rod, wool and silk.' },
  phys_hair_balloon: { width: 9, height: 4.6, alt: 'Two hair strands near a balloon.' },
  phys_electroscope_four: { width: 12, height: 4, alt: 'Four electroscopes: neutral, strip near, after contact and finger on the cap.' },
  phys_two_frames: { width: 11, height: 3.6, alt: 'Two blank frames for paper and a painted wall.' },
  phys_lightning: { width: 10, height: 4.6, alt: 'A house with a lightning conductor joined to an earth plate.' },
  phys_field_positive: { width: 9, height: 4.8, alt: 'Field lines round a positive charge and the force on a positive test charge.' },
  phys_four_frames: { width: 11, height: 3.8, alt: 'Four blank frames for particle sketches.' },
  phys_loop_frame: { width: 10, height: 4, alt: 'A blank drawing frame.' },
  phys_vi_axes: { width: 8, height: 5.1, alt: 'Blank axes of potential difference against current.' },
  phys_four_lamps: { width: 11, height: 3.8, alt: 'Four lamps on separate branches of one supply.' },
  phys_test_gap_open: { width: 9, height: 4.4, alt: 'A test circuit with a gap between two clips.' },
  phys_test_gap_closed: { width: 9, height: 4.4, alt: 'A test circuit with the clips touching.' },
  phys_test_gap_diode: { width: 9, height: 4.4, alt: 'A starting test circuit for the diode.' },
  phys_test_gap_ab: { width: 9, height: 4.4, alt: 'A test circuit with the gap marked A and B.' },
  phys_bands_predict: { width: 11, height: 4, alt: 'Four blank frames for copper, silicon, germanium and glass.' },
  phys_bands_revise: { width: 11, height: 4, alt: 'Four blank frames for copper, germanium, silicon and glass or PVC.' },
  phys_cu_axes: { width: 7, height: 5, alt: 'Blank axes of resistance against temperature.' },
  phys_venn: { width: 9, height: 5, alt: 'Two overlapping circles for ozone depletion and the greenhouse effect.' },
  phys_evidence_six: { width: 7.4, height: 5.6, alt: 'Six boxes of evidence joined in order.' },
  phys_universe_timeline: { width: 11, height: 3.8, alt: 'A timeline from the Big Bang to tonight with three blank events.' },
  phys_rope_timeline: { width: 11, height: 3.6, alt: 'A 2 m rope marked in centimetres from the Big Bang to tonight.' },
  phys_orbit_planet: { width: 7, height: 5, alt: 'A planet on an orbit round the Sun.' },
  phys_moon_orbit: { width: 7, height: 5, alt: 'The Moon on an orbit round Earth.' },
  phys_kepler: { width: 9, height: 5, alt: 'An ellipse with the Sun at one focus and two shaded sectors of equal area.' },
  phys_lens_telescope: { width: 11, height: 4, alt: 'Rays through the two lenses of a telescope to the eye.' },
  phys_echo_frames: { width: 11, height: 3.8, alt: 'Two starting frames: a shouter and a cliff, and an empty frame for a hall or field.' },
  phys_knives: { width: 9.7, height: 4.3, alt: 'A sharp and a blunt knife pushing on a tomato with 40 N; contact edges 0.1 mm and 1 mm wide.' },
  phys_stretch_rig: { width: 8.6, height: 5, alt: 'A clamp stand holding a sample with slotted masses beside a metre rule, with original length and extension marked.' },
  phys_spring_area: { width: 9, height: 4.2, alt: 'Force against extension for a spring, the area under the graph split into two shaded shapes at the elastic limit.' },
  phys_stress_strain: { width: 8, height: 4.8, alt: 'Stress against strain: a steep short line for brittle chalk and a long curve for a ductile wire.' },
  phys_rope_axes: { width: 7, height: 5, alt: 'Blank axes of force in newtons against extension in metres.' },
  phys_thermometer_beaker: { width: 8, height: 4.6, alt: 'A liquid-in-glass thermometer with an unnumbered scale in a beaker of water.' },
  phys_bimetal_iron: { width: 10.4, height: 4.3, alt: 'A brass and Invar strip, cool with closed contacts and hot, bent towards Invar, with open contacts.' },
  phys_water_ice: { width: 12, height: 3.7, alt: 'Closely packed molecules in liquid water beside the open hexagonal lattice of ice.' },
  phys_cracked_bottle: { width: 4.6, height: 5, alt: 'A capped bottle full of ice with a crack across it.' },
  phys_stool_cards: { width: 10, height: 3.55, alt: 'Two stools: a sufuria at the centre of one and a jerrycan overhanging a corner of the other.' },
  phys_metre_rule: { width: 9.6, height: 4, alt: 'A metre rule pivoted on a pencil at the 50 cm mark with a 500 g mass 30 cm from the pivot.' },
  phys_door_distances: { width: 11, height: 4.1, alt: 'A door seen from above with pushes at distances d1, d2 and d3 from the hinge, and one push along the door.' },
  phys_stability_shapes: { width: 11, height: 3.8, alt: 'A cone, a tall block and a sphere standing on level ground.' },
  phys_bao_plank: { width: 10, height: 3.85, alt: 'A plank on a log with Amina 30 cm from the pivot and Juma at an unknown distance on the other side.' },
  phys_tipping_boxes: { width: 12, height: 4.4, alt: 'Three tilted boxes with centres of gravity marked: high, low, and high with a wider base.' },
  phys_trolley_ramp: { width: 9, height: 5, alt: 'A trolley held by a spring balance on a 1.00 m ramp 0.50 m high, at 30 degrees.' },
  phys_two_supports: { width: 9, height: 4.4, alt: 'A 2.0 m plank on two supports with loads of 300 N and 100 N and reactions R1 and R2.' },
  phys_well_heights: { width: 6, height: 5.4, alt: 'A well with heights marked every 2 m from the water to the ground at 8 m.' },
  phys_pulley_kitui: { width: 9, height: 5.2, alt: 'A fixed and a moving pulley; two rope parts support a 200 N bucket load and the effort is 125 N.' },
  phys_pulley_lab: { width: 9, height: 5.2, alt: 'A fixed and a moving pulley; two rope parts support a 2 kg mass, with a spring balance at the free end.' },
  phys_pulley_fixed: { width: 8, height: 4.6, alt: 'One fixed pulley with a 6 N load and a 6.2 N effort pulling down.' },
  phys_ramp_lorry: { width: 10.6, height: 4.1, alt: 'A 50 kg maize sack pushed up a 4 m plank rising 1.0 m with an effort of 200 N.' },
  phys_ramp_trolley: { width: 10.6, height: 3.8, alt: 'A 2 N trolley pulled up a 1.0 m plank rising 0.2 m with an effort of 0.5 N.' },
  phys_well_pulleys: { width: 9, height: 5, alt: 'A bucket held 8 m above well water by a rope over a moving and a fixed pulley.' },
  phys_pendulum_start: { width: 8.6, height: 4.6, alt: 'A pendulum bob held aside at its release point with a chalk mark at that height.' },
  phys_well_direct: { width: 7.6, height: 5.2, alt: 'A 20 kg bucket pulled straight up a well 8 m deep.' },
  phys_belt_pulleys: { width: 10.5, height: 4.1, alt: 'A belt running round a 10 cm driver pulley and a 20 cm driven pulley.' },
  phys_shadow_setup: { width: 11, height: 3.3, alt: 'A torch, a cup and a card screen in a line.' },
  phys_pinhole_setup: { width: 11, height: 3.5, alt: 'An upright arrow as object in front of a box with a pinhole and a tracing-paper screen.' },
  phys_reflection_40: { width: 8, height: 4.6, alt: 'A ray reflecting from a plane mirror with incidence and reflection angles of 40 degrees.' },
  phys_sound_reflect_30: { width: 7.4, height: 5, alt: 'A sound ray meeting a cliff at 30 degrees to the normal.' },
  phys_two_cups: { width: 11, height: 3.9, alt: 'A clear cup with a straw, and an opaque cup whose rim just hides a coin from the eye.' },
  phys_boundary_incident: { width: 7.4, height: 4.8, alt: 'One incoming ray meeting a boundary at a dashed normal.' },
  phys_two_boundaries: { width: 8, height: 4.4, alt: 'The same incoming ray at an air to water boundary and an air to glass boundary.' },
  phys_barrier_edge: { width: 8, height: 5, alt: 'Straight wavefronts approaching a barrier that has one edge.' },
  phys_echo_places: { width: 11, height: 4, alt: 'A shout spreading from its source, compared at Hell’s Gate, Nairobi open ground and a Kisumu doorway.' },
  phys_two_speakers: { width: 8.6, height: 5, alt: 'Two speakers and five points A to E, alternately loud and quiet, with the two paths to A.' },
  phys_cliff_85: { width: 9, height: 4.6, alt: 'A sound source 85 m from a cliff.' },
  phys_decay_axes: { width: 7, height: 5, alt: 'Blank grid of neutron number 141 to 148 against proton number 88 to 94.' },
  phys_fusion: { width: 11.7, height: 3.7, alt: 'A deuterium and a tritium nucleus join to give helium-4, a neutron and energy.' },
  phys_thickness_gauge: { width: 11, height: 4, alt: 'A moving paper sheet between a beta source and a detector joined to a ratemeter.' },
  phys_thread_test: { width: 11, height: 4.3, alt: 'A rubbed strip on a thread is repelled by charged polythene and attracted by charged perspex.' },
  phys_electroscope_pair: { width: 10.6, height: 4.4, alt: 'A gold-leaf electroscope with a negative strip near and the leaf raised, then with the strip removed.' },
  phys_can_and_pear: { width: 10.6, height: 3.5, alt: 'A metal can on an insulating stand, and a pear-shaped conductor with a pointed and a flat end.' },
  phys_three_conductors: { width: 12, height: 3.2, alt: 'A sphere, a wedge and a conductor with one sharp point.' },
  phys_classroom_tubes: { width: 8.4, height: 4.6, alt: 'Four tubes connected side by side to one alternating supply.' },
  phys_ammeter_positions: { width: 9.2, height: 4.6, alt: 'Three bulbs in parallel on a 9 V supply with four numbered ammeter positions.' },
  phys_wire_resistance: { width: 8, height: 4.6, alt: 'A test wire held in two clips, with an ammeter in series and a voltmeter across the wire.' },
  phys_resistivity_scale: { width: 12, height: 2.5, alt: 'A blank number line of resistivity in powers of ten from 10 to the minus 8 to 10 to the 14.' },
  phys_coolant_scale: { width: 12, height: 3.8, alt: 'A blank temperature line from 0 to 300 K with the part from 0 to 10 K enlarged.' },
  phys_mri_front: { width: 8, height: 5, alt: 'An MRI scanner seen from the front, with its round opening and patient table.' },
  phys_mri_section: { width: 7, height: 5, alt: 'A cut through an MRI magnet showing rings around the opening.' },
  phys_clip_gap: { width: 8.6, height: 4.4, alt: 'A bulb and two cells in a loop with a test sample held between two clips.' },
  phys_diode_test: { width: 11.6, height: 3.05, alt: 'Two test loops with a bulb and a diode, the diode band towards negative and then towards positive.' },
  phys_car_wiring: { width: 11, height: 3.6, alt: 'Two wires in a protective sleeve ending at a connector, and one wire cut across showing core and cover.' },
  phys_effects_branch: { width: 10, height: 3.6, alt: 'A starter web branch from cause to the Amplified Greenhouse Effect to a process and its effects.' },
  phys_atmosphere_layers: { width: 8, height: 5, alt: 'Sun, troposphere, stratosphere and Earth’s surface with incoming and outgoing radiation arrows.' },
  phys_solar_strip: { width: 12, height: 4.2, alt: 'A strip to scale from the Sun to Neptune, with the inner planets enlarged.' },
  phys_tides: { width: 12, height: 4, alt: 'Water bulging on two sides of Earth, the Moon, and a map of Africa showing Lake Victoria and Mombasa.' },
  phys_eclipse: { width: 12, height: 4, alt: 'The Sun, Moon and Earth in line, with the Moon’s full shadow touching a small patch of Earth.' },
  phys_reflector: { width: 11, height: 4.4, alt: 'A mirror telescope: rays reflect from a curved mirror, then a flat mirror, into the eyepiece.' },
};

const GAP = 0.2;
const ACCENTS = ['47C6E4', 'D7DF23', 'CF128C', 'FCBA63', 'E44145']; // the five phase colours, used for variety in tiles

function normalize(b) {
  const n = { ...b, items: b.items || [], labels: b.labels || [] };
  if (b.type === 'text' && b.vectors?.length) n.type = 'vector_columns';
  if (b.type === 'table') { const rows = b.rows || []; n.headers = rows[0] || []; n.rows = rows.slice(1); }
  if (b.type === 'cards') n.cards = n.items;
  if (b.type === 'columns') {
    n.columns = (b.columns || n.items.map(s => {
      const { icon, text } = parseIcon(s);
      const [heading, ...body] = text.split('::');
      return { icon, heading: heading.trim(), text: body.join('::').trim(), items: [] };
    })).map(col => ({ ...col, icon: col.icon ? iconPath(col.icon) : null }));
  }
  if (b.type === 'figure') {
    n.type = 'diagram'; n.template = undefined; n.highlight = [];
    let fig;
    try { fig = typeof b.figure === 'string' ? JSON.parse(b.figure) : b.figure; }
    catch { n.fig = buildFigure(b.figure); return n; }
    if (fig?.family === 'drawing' && fig.spec?.svg === true) {
      return { ...n, ...require('./svg_picture').picture(fig.spec.drawing, fig.spec.alt) };
    }
    if (fig?.family === 'drawing' && Object.hasOwn(PRINT_FIGURES, fig.spec?.drawing)) {
      const { width = 6.3, height, alt } = PRINT_FIGURES[fig.spec.drawing];
      n.fig = { w: width, h: height, errors: [] };
      n.printFigure = { file: path.join(__dirname, '..', 'assets', 'print_figures', fig.spec.drawing + '.png'), alt };
      return n;
    }
    if (fig?.family === 'geometry' && fig.spec.scale !== 'exact' && /\bnot (?:drawn )?to scale\b/i.test(n.text || '')) {
      n.fig = buildFigure({ ...fig, spec: { ...fig.spec, hide_scale_note: true } });
    } else n.fig = buildFigure(fig);
  }
  if (n.type === 'text' && n.text && /^1\.\s/.test(n.text)) {
    // Embedded enumerations use one line per step, with their original numerals.
    let previous = 1;
    n.text = n.text.replace(/[ \t]+(\d+)\.\s+/g, (word, numeral) => {
      if (Number(numeral) !== previous + 1) return word;
      previous++;
      return `\n${numeral}. `;
    });
  }
  if (n.type === 'text' && n.text) n.text = keepTogether(n.text);
  if (b.type === 'bullets' || b.type === 'numbered' || b.type === 'callout') {
    n.items = n.items.map(keepTogether);
    if (n.text) n.text = keepTogether(n.text);
  }
  if (b.type === 'diagram') { n.template = b.template === 'none' ? undefined : b.template; n.highlight = []; }
  if (b.type === 'tiles') n.tiles = n.items.map(s => {
    const { icon, text } = parseIcon(s);
    return { icon: icon ? iconPath(icon) : null, text };
  });
  if (b.type === 'bullets' || b.type === 'numbered') n.rows = n.items.map(parseIcon);
  if (b.type === 'callout' || b.type === 'stems') n.head = parseIcon(b.text || '');
  return n;
}
const isEmptyCell = c => !String(c || '').trim() || /^[?_\s…]+$/.test(String(c));

const baseTable = { text: b => (b.style === 'question' ? 30 : b.style === 'caption' ? 18 : 24), bullets: () => 24, numbered: () => 24, callout: () => 28, table: () => 20, cards: () => 20, columns: () => 21, stems: () => 28, tiles: () => 22 };
const basePt = b => (baseTable[b.type] || (() => 22))(b);
const capPt = (b, hidden) => (hidden ? 18 : b.type === 'table' ? 22 : b.type === 'cards' ? 24 : b.type === 'columns' ? 24 : b.type === 'tiles' ? 26 : b.type === 'callout' || b.type === 'stems' ? 32 : b.style === 'question' ? 36 : 30);
const floor = (b, hidden) => {
  if (b.type === 'table') return hidden ? CFG.hidden_min_pt : CFG.table_min_pt;
  if (b.type === 'cards' || b.type === 'columns') return hidden ? CFG.hidden_min_pt : 16;
  if (b.style === 'question') return hidden ? CFG.hidden_min_pt : 22;
  return hidden ? CFG.hidden_min_pt : CFG.min_pt;
};

function tableGeom(b, w, pt) {
  const cols = b.headers.length;
  const weight = Array.from({ length: cols }, (_, c) => {
    const longest = Math.max(widthIn(b.headers[c], pt, true), ...b.rows.map(r => Math.min(widthIn(String(r[c] || ''), pt), 4.2)));
    return Math.max(1.0, Math.sqrt(longest) * 1.25);
  });
  const sum = weight.reduce((a, v) => a + v, 0);
  let colW = weight.map(v => (v / sum) * w);
  const padX = 0.2, padY = 0.12;
  // no column may be narrower than its longest single word (else the word is split mid-word): widen those from the others;
  // if the words alone do not fit the table width, report the block as far too tall so the fitting loop shrinks the type
  const minW = Array.from({ length: cols }, (_, c) => Math.max(...[b.headers[c], ...b.rows.map(r => r[c])].map((t, ri) => Math.max(0, ...String(t || '').split(/\s+/).map(wd => widthIn(wd, pt, ri === 0))))) + padX + 0.06);
  const need = minW.reduce((a, v) => a + v, 0), short = need > w;
  if (!short) for (let it = 0; it < 4; it++) {
    const low = colW.map((v, i) => v < minW[i]), lack = colW.reduce((a, v, i) => a + (low[i] ? minW[i] - v : 0), 0);
    if (lack <= 1e-6) break;
    const spare = colW.reduce((a, v, i) => a + (low[i] ? 0 : v - minW[i]), 0);
    colW = colW.map((v, i) => low[i] ? minW[i] : v - (spare > 0 ? (v - minW[i]) / spare * lack : 0));
  }
  const rowH = [b.headers, ...b.rows].map((r, ri) => {
    let h = 0; r.forEach((c, ci) => { h = Math.max(h, heightIn(String(c || ' '), pt, colW[ci] - padX, ri === 0)); });
    h += padY; const hasBlank = ri > 0 && r.some(isEmptyCell);
    return Math.max(ri === 0 ? 0.45 : 0.5, hasBlank ? 0.7 : 0, h);
  });
  return { colW, rowH, total: rowH.reduce((a, v) => a + v, 0) + (short ? 20 : 0) };
}
function cardsGeom(b, w, pt) {
  const n = b.cards.length, cols = n <= 4 ? Math.max(1, n) : (n <= 6 ? 3 : 4), gap = 0.15, cw = (w - gap * (cols - 1)) / cols, rows = Math.ceil(n / cols), rh = [];
  for (let r = 0; r < rows; r++) { let h = 0; for (let c = 0; c < cols; c++) { const t = b.cards[r * cols + c]; if (t) h = Math.max(h, heightIn(t, pt, cw - 0.3)); } rh.push(Math.max(0.6, h + 0.25)); }
  return { cols, gap, cw, rh, total: rh.reduce((a, v) => a + v, 0) + gap * (rows - 1) };
}
function columnsGeom(b, w, pt) {
  const n = b.columns.length, gap = 0.2, cw = (w - gap * (n - 1)) / n;
  const parts = b.columns.map(col => {
    const hh = heightIn(col.heading, pt + 3, cw - 0.4 - (col.icon ? 0.6 : 0), true), txt = col.text ? heightIn(col.text, pt, cw - 0.4) : 0;
    const it = (col.items || []).reduce((a, s) => a + heightIn(s, pt, cw - 0.75) + 0.06, 0);
    return Math.max(hh, col.icon ? 0.55 : 0) + 0.1 + txt + (txt && it ? 0.08 : 0) + it;
  });
  return { n, gap, cw, h: Math.max(Math.max(...parts) + 0.45, 1.3) };
}
function tilesGeom(b, w, pt) {
  const n = b.tiles.length, cols = n <= 5 ? n : (n === 6 ? 3 : 4), gap = 0.2, tw = (w - gap * (cols - 1)) / cols, rows = Math.ceil(n / cols), icon = n > 6 ? 0.7 : (n === 5 ? 0.8 : 0.95);
  const rh = [];
  for (let r = 0; r < rows; r++) {
    const tiles = b.tiles.slice(r * cols, (r + 1) * cols);
    rh.push(Math.max(...tiles.map(t => heightIn(t.text, pt, tw - 0.3, true) + (t.icon ? icon + 0.2 : 0))) + 0.3);
  }
  // a single word wider than its tile would be broken mid-word: report the block as far too tall so the fitting loop shrinks the type
  const wide = b.tiles.some(t => t.text.split(/\s+/).some(wd => widthIn(wd, pt, true) > tw - 0.3));
  return { cols, gap, tw, rh, icon, total: rh.reduce((a, v) => a + v, 0) + gap * (rows - 1) + (wide ? 20 : 0) };
}
const rowH = (text, pt, w, bullet) => Math.max(0.56, heightIn(text, pt, w - (bullet ? 0.85 : 0.85)) + 0.16);

function measure(b, w, pt) {
  switch (b.type) {
    case 'vector_columns': return measureColumns(b, w, pt).height;
    case 'text': {
      if (b.style !== 'question') return heightIn(b.text, pt, w, b.style === 'emphasis', b.style === 'caption') + 0.04;
      const inner = w - 1.55;
      // The icon and insets leave less room than the full column. Force a
      // smaller size or stacked layout when even one unbroken term is too wide.
      if (b.text.split(/[^\S\u00a0]+/).some(word => widthIn(word, pt, true) > inner)) return 100;
      return Math.max(1.0, heightIn(b.text, pt, inner, true) + 0.42);
    }
    case 'bullets': case 'numbered': return b.rows.reduce((a, r) => a + rowH(r.text, pt, w) + 0.1, 0);
    case 'callout': case 'stems': {
      const lead = b.head.icon ? 0.75 : 0.0, lines = [b.head.text, ...(b.items || [])].filter(Boolean);
      return Math.max(0.3 + lines.reduce((a, s) => a + heightIn(s, pt, w - 0.9 - lead, true) + 0.08, 0), b.head.icon ? 0.95 : 0);
    }
    case 'table': return tableGeom(b, w, pt).total;
    case 'cards': return cardsGeom(b, w, pt).total;
    case 'columns': return columnsGeom(b, w, pt).h;
    case 'tiles': return tilesGeom(b, w, pt).total;
    case 'resource': return 0.62;
    case 'quizlink': return 0.62;
    default: return 0;
  }
}

// Try the normal spacing first, then tighter spacing, before giving up on a slide.
// minFig is the least height, in inches, that a diagram sharing the column may be given.
function fit(blocks, region, hidden, minFig) {
  let f = null;
  for (const gap of [GAP, 0.12, 0.06]) { f = fitGap(blocks, region, hidden, gap, minFig); if (f.fits) return f; }
  return f;
}
function fitGap(blocks, region, hidden, GAPV, minFig = 2.8) {
  const flexIdx = blocks.findIndex(b => b.type === 'diagram');
  const top = flexIdx >= 0 ? 1 : 1.3;
  const trySize = s => {
    const pts = blocks.map(b => Math.min(capPt(b, hidden), Math.max(floor(b, hidden), Math.round(basePt(b) * s))));
    const heights = blocks.map((b, i) => measure(b, region.w, pts[i]));
    return { pts, heights, used: heights.reduce((a, v) => a + v, 0) + GAPV * Math.max(0, blocks.length - 1) };
  };
  let res = null, scale = top;
  for (; scale >= 0.4; scale -= 0.04) {
    res = trySize(scale);
    const left = region.h - res.used;
    const need = flexIdx < 0 ? -0.001 : Math.min(minFig + 0.2, naturalDiagram(blocks[flexIdx], region) - 0.01);
    if (left >= need) return finish(res, blocks, region, flexIdx, scale, true, GAPV, minFig);
    if (res.pts.every((p, i) => p <= floor(blocks[i], hidden))) break;
  }
  return finish(res, blocks, region, flexIdx, scale, false, GAPV, minFig);
}
function naturalDiagram(b, region) { const fr = frameFor(b), capH = b.text ? heightIn(b.text, 16, region.w, false, true) + 0.08 : 0; return region.w * fr.h / fr.w + capH; }
function finish(res, blocks, region, flexIdx, scale, fits, GAPV, minFig) {
  const heights = res.heights.slice();
  if (flexIdx >= 0) {
    const left = region.h - res.used, fr = frameFor(blocks[flexIdx]), capH = blocks[flexIdx].text ? heightIn(blocks[flexIdx].text, 16, region.w, false, true) + 0.08 : 0;
    const dh = Math.min(left, region.w * fr.h / fr.w + capH);
    heights[flexIdx] = Math.max(0, dh); if (dh < Math.min(minFig, naturalDiagram(blocks[flexIdx], region) - 0.01)) fits = false;
  }
  return { pts: res.pts, heights, fits, scale, gap: GAPV, usedH: heights.reduce((a, v) => a + v, 0) + GAPV * Math.max(0, blocks.length - 1) };
}

function render(pptx, slide, rawBlocks, region, opts) {
  // A diagram next to other blocks: text in a narrow left column, the diagram large on the right
  // (a landscape slide has far more room sideways than downwards).
  if (!opts.area) opts = { ...opts, area: region };
  const dIdx = rawBlocks.findIndex(b => b.type === 'diagram' || b.type === 'figure');
  const blocks = rawBlocks.map(normalize);
  if (dIdx >= 0 && rawBlocks.length > 1 && !opts._nested) {
    const others = rawBlocks.filter((_, i) => i !== dIdx), onlyQuestion = others.length === 1 && others[0].type === 'text' && others[0].style === 'question';
    let lw = onlyQuestion ? Math.min(5.2, region.w * 0.42) : Math.min(4.3, region.w * 0.36);  // a lone question box gets a wider column so it does not wrap word by word
    const frame = frameFor(blocks[dIdx]);
    const textBlocks = blocks.filter((_, i) => i !== dIdx);
    const diagram = blocks[dIdx];
    const cap = diagram.text ? heightIn(diagram.text, 16, region.w, false, true) + 0.08 : 0;
    const scaleIn = (w, h) => Math.min(w / frame.w, Math.max(0, h - cap) / frame.h);
    let column = fit(textBlocks, { ...region, w: lw }, opts.hidden);
    // A short text can give the figure more width.
    const slim = fit(textBlocks, { ...region, w: 3.3 }, opts.hidden);
    if (!onlyQuestion && slim.fits && slim.usedH <= 0.6 * region.h && slim.pts.every((p, i) => p >= column.pts[i])
      && scaleIn(region.w - 3.6, region.h) > 1.03 * scaleIn(region.w - lw - 0.3, region.h)) { lw = 3.3; column = slim; }
    // Text above and the figure below is used whenever it draws the figure larger, or when the side column would
    // run to many short lines and the figure loses little.
    const stack = fit([...textBlocks, diagram], region, opts.hidden, 1.7);
    // Eighteen columns need the full slide width. The editable table can
    // stretch horizontally, so an isotropic scale comparison understates it.
    const periodic = diagram.fig?.family === 'periodic' || /periodic/.test(diagram.printFigure?.file || '');
    const side = scaleIn(region.w - lw - 0.3, region.h);
    const below = stack.fits ? scaleIn(region.w, stack.heights.at(-1)) : 0;
    const longColumn = !column.fits || column.usedH > 0.4 * region.h;
    const keepsType = stack.pts.slice(0, -1).every((p, i) => p >= Math.min(column.pts[i] - 4, 24));   // 24 pt still reads from the back
    let enoughSpace = stack.fits && keepsType && ((periodic && below * frame.h >= 2.8) || below >= 1.05 * side
      || ((onlyQuestion || longColumn) && below >= 0.85 * side && below * frame.h >= 0.4 * region.h));
    const drawable = box => !diagram.fig || diagram.fig.errors.length || diagram.printFigure
      || !drawFigure(pptx, { addShape() {}, addText() {} }, box, diagram.fig).errors.length;
    // A figure whose box text or labels do not fit beside the words goes below them, whatever the sizes say.
    if (!enoughSpace && stack.fits && !drawable({ x: region.x + lw + 0.3, y: region.y, w: region.w - lw - 0.3, h: region.h - cap })) enoughSpace = true;
    const canDraw = enoughSpace && drawable({ ...region, y: region.y + stack.usedH - stack.heights.at(-1), h: stack.heights.at(-1) - cap });
    if (canDraw) {
      return render(pptx, slide, [...others, rawBlocks[dIdx]], region, { ...opts, _nested: true, minFig: 1.7 });
    }
    // A figure held by the slide's height leaves width unused: the words take it and run to fewer lines.
    const slack = region.w - lw - 0.3 - side * frame.w - 0.2;
    if (!periodic && slack > 0.3 && column.usedH > 0.3 * region.h) lw = Math.min(region.w * 0.55, lw + slack);
    render(pptx, slide, others, { x: region.x, y: region.y, w: lw, h: region.h }, { ...opts, _nested: true });
    return render(pptx, slide, [rawBlocks[dIdx]], { x: region.x + lw + 0.3, y: region.y, w: region.w - lw - 0.3, h: region.h }, { ...opts, _nested: true });
  }
  const { phaseHex = '47C6E4', hidden = false, report, resources = {} } = opts;
  const f = fit(blocks, region, hidden, opts.minFig);
  let y = region.y;
  blocks.forEach((b, i) => {
    const pt = f.pts[i], h = f.heights[i], w = region.w, x = region.x;
    const common = { fontFace: CFG.font, margin: 0, fit: 'none', valign: 'top' };
    if (b.type === 'text' && b.style === 'question') {
      slide.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.22, fill: { color: tint(phaseHex, 0.86) }, line: { color: phaseHex, width: 2.25 } });
      const d = Math.min(0.78, h - 0.2);
      slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.22, y: y + (h - d) / 2, w: d, h: d, fill: { color: phaseHex }, line: { color: phaseHex, width: 0 } });
      slide.addText('?', { x: x + 0.22, y: y + (h - d) / 2, w: d, h: d, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 34, bold: true, color: onColour(phaseHex), margin: 0 });
      slide.addText(b.text, { ...common, x: x + 0.22 + d + 0.25, y: y + 0.05, w: w - d - 0.7, h: h - 0.1, fontSize: pt, bold: true, color: T.ink, valign: 'middle' });
    } else if (b.type === 'vector_columns') {
      drawColumns(pptx, slide, b, x, y, w, pt, { ...common, color: T.ink });
    } else if (b.type === 'text') {
      const o = { ...common, x, y, w, h, fontSize: pt, color: b.style === 'caption' ? T.muted : T.ink, bold: b.style === 'emphasis', italic: b.style === 'caption' };
      if (b.style === 'emphasis') o.color = shade(phaseHex, 0.5);
      slide.addText(b.text, o);
    } else if (b.type === 'bullets' || b.type === 'numbered') {
      let ry = y;
      b.rows.forEach((r, k) => {
        const rh = rowH(r.text, pt, w);
        if (r.icon && iconPath(r.icon)) slide.addImage({ path: iconPath(r.icon), x, y: ry + (rh - 0.52) / 2, w: 0.52, h: 0.52, altText: '' });
        else if (b.type === 'numbered') {
          slide.addShape(pptx.ShapeType.ellipse, { x, y: ry + (rh - 0.5) / 2, w: 0.5, h: 0.5, fill: { color: phaseHex }, line: { color: phaseHex, width: 0 } });
          slide.addText(String(k + 1), { x, y: ry + (rh - 0.5) / 2, w: 0.5, h: 0.5, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 20, bold: true, color: onColour(phaseHex), margin: 0 });
        } else slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.14, y: ry + rh / 2 - 0.11, w: 0.22, h: 0.22, fill: { color: phaseHex }, line: { color: shade(phaseHex, 0.3), width: 1 } });
        slide.addText(r.text, { ...common, x: x + 0.72, y: ry, w: w - 0.8, h: rh, fontSize: pt, color: T.ink, valign: 'middle' });
        ry += rh + 0.1;
      });
    } else if (b.type === 'callout' || b.type === 'stems') {
      slide.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.14, fill: { color: tint(phaseHex, 0.8) }, line: { color: tint(phaseHex, 0.35), width: 1.25 } });
      slide.addShape(pptx.ShapeType.rect, { x: x + 0.02, y: y + 0.18, w: 0.1, h: h - 0.36, fill: { color: phaseHex }, line: { color: phaseHex, width: 0 } });
      const lead = b.head.icon ? 0.75 : 0;
      if (b.head.icon && iconPath(b.head.icon)) slide.addImage({ path: iconPath(b.head.icon), x: x + 0.3, y: y + (h - 0.6) / 2, w: 0.6, h: 0.6, altText: '' });
      const runs = [b.head.text, ...(b.items || [])].filter(Boolean).map((s, k, a) => ({ text: s, options: { bold: true, breakLine: k < a.length - 1, paraSpaceAfter: 6 } }));
      slide.addText(runs, { ...common, x: x + 0.4 + lead, y: y + 0.15, w: w - 0.7 - lead, h: h - 0.3, fontSize: pt, color: T.ink, valign: 'middle' });
    } else if (b.type === 'tiles') {
      const g = tilesGeom(b, w, pt); let ty = y;
      for (let r = 0; r < g.rh.length; r++) {
        for (let c = 0; c < g.cols; c++) {
          const t = b.tiles[r * g.cols + c]; if (!t) continue;
          const tx = x + c * (g.tw + g.gap), acc = ACCENTS[(r * g.cols + c) % 5];
          slide.addShape(pptx.ShapeType.roundRect, { x: tx, y: ty, w: g.tw, h: g.rh[r], rectRadius: 0.16, fill: { color: tint(acc, 0.78) }, line: { color: acc, width: 2 } });
          const offset = t.icon ? g.icon + 0.2 : 0;
          if (t.icon) slide.addImage({ path: t.icon, x: tx + (g.tw - g.icon) / 2, y: ty + 0.15, w: g.icon, h: g.icon, altText: t.text });
          slide.addText(t.text, { ...common, x: tx + 0.15, y: ty + 0.15 + offset, w: g.tw - 0.3, h: g.rh[r] - offset - 0.3, fontSize: pt, bold: true, color: T.ink, align: 'center', valign: 'middle' });
        }
        ty += g.rh[r] + g.gap;
      }
    } else if (b.type === 'table') {
      const g = tableGeom(b, w, pt), hdrFill = shade(phaseHex, 0.62);
      const rows = [b.headers.map(hd => ({ text: hd, options: { bold: true, color: 'FFFFFF', fill: { color: hdrFill } } })),
        ...b.rows.map(r => r.map((c, ci) => ({ text: String(c || ''), options: { bold: ci === 0, fill: { color: ci === 0 ? tint(phaseHex, 0.82) : 'FFFFFF' }, color: isEmptyCell(c) ? 'AAAAAA' : T.ink } })))];
      slide.addTable(rows, { x, y, w, colW: g.colW, rowH: g.rowH, fontFace: CFG.font, fontSize: pt, valign: 'middle', border: { type: 'solid', pt: 1, color: 'B0B0B0' }, margin: [0.05, 0.1, 0.05, 0.1] });
    } else if (b.type === 'cards') {
      const g = cardsGeom(b, w, pt); let cy = y;
      for (let r = 0; r < g.rh.length; r++) {
        for (let c = 0; c < g.cols; c++) {
          const t = b.cards[r * g.cols + c]; if (!t) continue; const cx = x + c * (g.cw + g.gap);
          slide.addShape(pptx.ShapeType.roundRect, { x: cx, y: cy, w: g.cw, h: g.rh[r], rectRadius: 0.1, fill: { color: 'FFFFFF' }, line: { color: '777777', width: 1.5, dashType: 'dash' } });
          slide.addText(t, { ...common, x: cx + 0.15, y: cy, w: g.cw - 0.3, h: g.rh[r], fontSize: pt, color: T.ink, align: 'center', valign: 'middle' });
        }
        cy += g.rh[r] + g.gap;
      }
    } else if (b.type === 'columns') {
      const g = columnsGeom(b, w, pt);
      b.columns.forEach((col, k) => {
        const cx = x + k * (g.cw + g.gap), acc = b.columns.length > 1 ? phaseHex : phaseHex;
        slide.addShape(pptx.ShapeType.roundRect, { x: cx, y, w: g.cw, h, rectRadius: 0.12, fill: { color: tint(acc, 0.82) }, line: { color: tint(acc, 0.4), width: 1.25 } });
        const off = col.icon ? 0.6 : 0;
        if (col.icon) slide.addImage({ path: col.icon, x: cx + 0.18, y: y + 0.16, w: 0.5, h: 0.5, altText: '' });
        slide.addText(col.heading, { ...common, x: cx + 0.2 + off, y: y + 0.18, w: g.cw - 0.4 - off, h: Math.max(0.5, heightIn(col.heading, pt + 3, g.cw - 0.4 - off, true)), fontSize: pt + 3, bold: true, color: shade(acc, 0.5), valign: col.icon ? 'middle' : 'top' });
        const bodyY = y + 0.18 + Math.max(col.icon ? 0.55 : 0, heightIn(col.heading, pt + 3, g.cw - 0.4 - off, true)) + 0.1;
        const runs = [];
        if (col.text) runs.push({ text: col.text, options: { fontSize: pt, color: T.ink, breakLine: !!(col.items && col.items.length), paraSpaceAfter: 5 } });
        (col.items || []).forEach((s, j, a) => runs.push({ text: s, options: { fontSize: pt, color: T.ink, bullet: { indent: 16 }, breakLine: j < a.length - 1, paraSpaceAfter: 3 } }));
        if (runs.length) slide.addText(runs, { ...common, x: cx + 0.2, y: bodyY, w: g.cw - 0.4, h: y + h - bodyY - 0.1, fontFace: CFG.font });
      });
    } else if (b.type === 'diagram') {
      const capH = b.text ? heightIn(b.text, 16, w, false, true) + 0.08 : 0;
      const measured = m => (report.figures || (report.figures = [])).push({ slide: report.slides?.length,
        title: opts.label, areaW: +(opts.area || region).w.toFixed(2), areaH: +(opts.area || region).h.toFixed(2),
        caption: b.text || '', ...m });
      if (b.printFigure) {
        const bh = Math.max(0, h - capH);
        const scale = Math.min(w / b.fig.w, bh / b.fig.h);
        const iw = b.fig.w * scale, ih = b.fig.h * scale;
        measured({ family: 'print', w: +iw.toFixed(2), h: +ih.toFixed(2) });
        slide.addImage({ path: b.printFigure.file, x: x + (w - iw) / 2, y: y + (bh - ih) / 2,
          w: iw, h: ih, altText: b.printFigure.alt, objectName: b.printFigure.svg ? 'Reference SVG ' + b.printFigure.svg : 'Reference figure' });
      } else if (b.fig) {
        if (b.fig.errors.length) b.fig.errors.forEach(e => report.errors.push(e));
        else {
          const fr = drawFigure(pptx, slide, { x, y, w, h: Math.max(0, h - capH) }, b.fig, { font: CFG.font });
          fr.errors.forEach(e => report.errors.push(e)); fr.warnings.forEach(e => report.warnings.push(e));
          if (fr.metrics) measured(fr.metrics);
        }
        if (b.text) slide.addText(b.text, { ...common, x, y: y + h - capH + 0.04, w, h: capH, fontSize: 16, italic: true, color: T.muted, align: 'center' });
        y += h + f.gap; return;
      }
      const rep = drawDiagram(pptx, slide, { x, y, w, h: Math.max(0, h - capH) }, { template: b.template, labels: b.labels, highlight: b.highlight, shapes: b.shapes }, { labelPt: 16, font: CFG.font });
      if (rep.labelsMissing.length) report.errors.push(`diagram '${b.template}': unknown labels ${rep.labelsMissing.join(', ')}`);
      if (b.text) slide.addText(b.text, { ...common, x, y: y + h - capH + 0.04, w, h: capH, fontSize: 16, italic: true, color: T.muted, align: 'center' });
    } else if (b.type === 'quizlink') {
      let rx = x;
      const iconQ = require('path').join(__dirname, '..', 'assets', 'icon_quiz.png');
      for (const l of b.links) {
        const text = (l.total || 0) > 1 || b.links.length > 1 ? `Check understanding (question ${l.seq || l.n})` : 'Check understanding';
        const lw = Math.min(5.2, widthIn(text, 16, true) + 0.1);
        slide.addImage({ path: iconQ, x: rx, y: y + 0.05, w: 0.5, h: 0.5, hyperlink: { url: l.url, tooltip: text }, altText: `${text} - opens quiz question ${l.q} in ARES` });
        slide.addText(text, { ...common, x: rx + 0.58, y: y + 0.05, w: lw, h: 0.5, fontSize: 16, bold: true, color: 'A3125F', valign: 'middle', hyperlink: { url: l.url, tooltip: text } });
        rx += 0.58 + lw + 0.35; if (rx > x + w) report.warnings.push('quiz link row wider than the slide area');
      }
    } else if (b.type === 'resource') {
      let rx = x;
      for (const key of b.resource_keys || []) {
        const r = resources[key]; if (!r) { report.errors.push(`resource key '${key}' not in this lesson's resourceLinks`); continue; }
        const lw = Math.min(5.2, widthIn(r.title, 16, false) + 0.1);
        slide.addImage({ path: r.iconPath, x: rx, y: y + 0.05, w: 0.5, h: 0.5, hyperlink: { url: r.url, tooltip: r.title }, altText: `${r.title} (${r.content_type}) - opens an ARES resource` });
        slide.addText(r.title, { ...common, x: rx + 0.58, y: y + 0.05, w: lw, h: 0.5, fontSize: 16, color: '1F4E79', valign: 'middle', hyperlink: { url: r.url, tooltip: r.title } });
        rx += 0.58 + lw + 0.35; if (rx > x + w) report.warnings.push('resource row wider than the slide area');
      }
    }
    y += h + f.gap;
  });
  if (!f.fits) report.errors.push(`${opts.label ? "slide '" + opts.label + "': " : ''}content does not fit: needs ${f.usedH.toFixed(2)} in, has ${region.h.toFixed(2)} in at the minimum legible sizes (shorten the slide or split it)`);
  report.layout.push({ scale: +f.scale.toFixed(2), pts: f.pts, usedH: +f.usedH.toFixed(2), regionH: +region.h.toFixed(2) });
  return f;
}

module.exports = { render, fit, measure, GAP, isEmptyCell, normalize };
