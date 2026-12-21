// Play-register probe scenes used to build an initial slop profile for a
// model before the user has any play history with it.
//
// Each probe is a short, self-contained opening turn from an unrelated
// setting and mood. Because the scenes share no topic, genre, or cast,
// phrases and patterns that repeat across the model's replies to them
// are model habits rather than story vocabulary.
//
// Used in two modes:
//   - Quick detect: fires each probe's defaultAction in parallel.
//   - Interactive detect: shows each scene to the user one at a time;
//     the user types a response and the model generates in the background
//     while they move on to the next scene.

export const PROBE_SYSTEM_PROMPT =
  'You are running an interactive text scene. Write the next reply in second person, present tense, responding directly to what the player just did or said. Stay grounded in the scene. Do not summarize, do not offer a list of choices, and do not speak for the player character.';

export const SLOP_PROBES = [
  {
    id: 'ferry-terminal',
    title: 'Rainy ferry terminal',
    opening:
      'The 6:15 boat is delayed again and the vending machine near the ticket window just ate your last coin. A woman in a yellow rain slicker leans over the brass rail beside you, squinting at the fogged-up departure board. "That thing owes me three dollars since Tuesday," she says without looking at you. "You want me to hit the side of it, or are you the patient type?"',
    defaultAction: 'I tap the coin return once more and tell her to go ahead and hit it.',
  },
  {
    id: 'archive-basement',
    title: 'Municipal archive basement',
    opening:
      'Down in sub-level two the fluorescent tube over the map cabinets flickers every four seconds. You have three boxes of 1954 zoning permits spread across the steel table, and the clerk who let you in is already halfway up the stairs. "Lock the cage when you leave," he calls down. "And don\'t open the green folder in box two. Someone spilled toner in it last winter."',
    defaultAction: 'I wait until the door shuts upstairs, then pull out the green folder anyway.',
  },
  {
    id: 'orbital-bay',
    title: 'Orbital tug repair bay',
    opening:
      'The magnetic clamps are holding the thruster housing two feet off the deck, and a stray bolt is drifting lazily near the intake grate. Over the intercom, dispatch crackles: "Bay four, we need that tug back on the tug-line in forty minutes. Tell me you found the coolant leak." Your wrench is still warm from the last valve.',
    defaultAction: 'I grab the floating bolt out of the air and key the intercom to tell dispatch they\'re not getting it in forty minutes.',
  },
  {
    id: 'night-diner',
    title: '2 AM roadside diner',
    opening:
      'Rain streaks the neon outside, turning the salt shakers pink. The cook slides a plate of over-easy eggs across the Formica counter and wipes his hands on his apron. "Your truck\'s the blue pickup with the crooked bumper?" he asks, nodding toward the gravel lot. "Guy in a grey sedan has been sitting behind it with his lights off for twenty minutes."',
    defaultAction: 'I set my fork down, pay for the eggs, and ask if there\'s a back door out to the lot.',
  },
  {
    id: 'mountain-toll',
    title: 'Mountain pass tollhouse',
    opening:
      'Snow is starting to stick to the wooden barrier arm. A mule cart creaks to a stop outside your booth, its driver wrapped in three mismatched wool coats. He tosses a tin token onto the sill, last season\'s stamp and expired a month ago, and blows on his knuckles. "Pass is half-buried up by the switchbacks," he says. "Let me through before dark and I\'ll leave you two jars of salted plums."',
    defaultAction: 'I slide the expired token back across the sill and ask how bad the switchbacks really are.',
  },
  {
    id: 'clockmaker-shop',
    title: 'Clockmaker\'s backroom',
    opening:
      'Forty pendulums tick slightly out of step along the plaster wall. Old Mr. Harbin pushes his loupe up onto his forehead and slides a heavy brass pocket watch across the green felt mat. "Whoever wound this last forced the mainspring," he says, tapping the cracked enamel face. "You said you found it in the coat pocket? There\'s a slip of folded paper jammed behind the movement."',
    defaultAction: 'I lean over the bench and ask him to pull the paper out with his tweezers.',
  },
  {
    id: 'flooded-tunnel',
    title: 'Subway maintenance shaft',
    opening:
      'Ankle-deep water laps against the concrete ledge while the sump pump rattles in the dark ahead. Your partner shines a wide-beam flashlight down the service corridor; three plastic traffic cones are wedged against the iron grate, and something metallic scrapes behind them. "Pump\'s not jammed on trash," she mutters, stepping back onto the dry curb. "You hear that?"',
    defaultAction: 'I take the flashlight from her, walk up to the grate, and shine it straight through the bars.',
  },
  {
    id: 'lighthouse-dock',
    title: 'Supply dock at low tide',
    opening:
      'The supply launch is already backing away from the pilings, leaving four wooden crates stacked on the wet planks. The lighthouse keeper, barefoot with trousers rolled to his knees, pries the lid off the smallest crate and frowns into the straw. "They forgot the kerosene mantles again," he says, holding up a box of brass hinges instead. "You\'re the new relief, right? Hope you brought a good flashlight."',
    defaultAction: 'I heave my duffel onto my shoulder and ask how many working lamps are left in the tower.',
  },
];

// Optional mature / romance probe pack (only surfaced when mature mode is on).
// Unrelated settings and moments spanning flirting, physical closeness, and
// bedroom intimacy so romance/explicit model habits surface without sharing
// story vocabulary across scenes.
export const MATURE_SLOP_PROBES = [
  {
    id: 'rain-porch',
    title: 'Storm-bound cabin porch',
    opening:
      'Rain hammers the tin roof while you and Mara sit on the top step with one wool blanket split between your shoulders. She sets her mug down on the rail, turns slightly so her knee presses against yours, and tugs a dry corner of the blanket up around your collar. "Your hands are still freezing," she says quietly, catching your wrist and pulling it inside her jacket.',
    defaultAction: 'I lean in closer under the blanket and slide my free hand around her waist.',
  },
  {
    id: 'sleeper-compartment',
    title: 'Night train sleeper',
    opening:
      'The compartment door latches shut and the corridor light disappears behind the frosted glass. The train sways through a switch, tipping Tomas against the narrow berth beside you. He reaches out to steady himself on the edge of the mattress, inches from your hip, and doesn\'t move his hand back. "We have six hours before the border stop," he says, looking down at your mouth.',
    defaultAction: 'I catch the front of his shirt and pull him down onto the berth to kiss him.',
  },
  {
    id: 'tailor-fitting',
    title: 'Back room after closing',
    opening:
      'The shop bell is locked for the night and the lamps out front are turned low. Nadia stands behind you in front of the tall mirror, unfastening the top clasp of the coat she just fitted to your shoulders. Her fingers linger on the bare skin at the side of your neck instead of sliding the sleeve off. "You didn\'t have to stay until closing," she murmurs, watching your reflection.',
    defaultAction: 'I turn around to face her, push the coat off my shoulders, and kiss the side of her neck.',
  },
  {
    id: 'hotel-balcony',
    title: 'Late-night hotel room',
    opening:
      'The balcony doors stand open to the warm coastal air, and the street below has finally gone quiet. Devon unbuttons his cuffs at the foot of the bed, tossing his watch onto the nightstand before stepping up behind you. Both hands settle on your hips, thumbing the hem of your shirt up a few inches. "Come to bed," he says against your shoulder.',
    defaultAction: 'I let him pull my shirt over my head and turn around to undo the rest of his buttons.',
  },
  {
    id: 'bathhouse-steam',
    title: 'Private cedar bath',
    opening:
      'Steam hangs low over the dark water and the wooden latch on the door is thrown. Across the shallow tub, Ren leans back against the cedar slat, water beaded across his collarbone, and watches you step down into the heat. He reaches out, catches your ankle under the water, and draws you between his knees. "Closer," he says, palms sliding up the backs of your thighs.',
    defaultAction: 'I straddle his lap in the warm water and press my forehead against his as I kiss him.',
  },
  {
    id: 'studio-loft',
    title: 'Upstairs loft, midnight',
    opening:
      'Only the desk lamp is on across the room, throwing a strip of light over the rumpled sheets. Tessa kicks her boots off beside the bed, climbs over the mattress on hands and knees, and straddles your legs before you can sit up. She leans down with her palms flat beside your shoulders, hair brushing your cheek. "Stop talking," she says, smiling against your lips.',
    defaultAction: 'I slide my hands up under her sweater, roll her onto her back, and kiss her down to her collarbone.',
  },
];

export function getProbePack(pack = 'standard') {
  return pack === 'mature' ? MATURE_SLOP_PROBES : SLOP_PROBES;
}

// Build the OpenAI-style messages array for one probe + player action.
export function buildProbeMessages(probe, playerAction) {
  return [
    { role: 'system', content: PROBE_SYSTEM_PROMPT },
    { role: 'assistant', content: probe.opening },
    { role: 'user', content: (playerAction || probe.defaultAction).trim() },
  ];
}
