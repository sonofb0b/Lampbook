// Rebuilds the shape of a premise's story from the adventure list.
//
// parent_file does NOT describe that shape. Regenerating a reply ("swiping")
// always branches from the adventure the player is currently in, so five
// regenerations at the same point produce a chain of five parents - each
// one a level deeper than the last - even though all five diverge from the
// same message. Drawn from parent_file, that's a staircase, and every row
// has to wear a branch icon because every row really is a branch.
//
// Every adventure stores its complete message list, and the server
// fingerprints each message into summary.path_key. Two adventures whose
// fingerprints match up to some position share that history, and the first
// position where they differ is where they truly diverge. Grouping by
// history instead of by pointer collapses regeneration chains into a
// single point, and only real divergences (different content, or a fork
// that was played on) stay apart.
//
// Pure, like the other non-UI modules: takes the summary list, returns plain
// objects. No DOM, no store, no state kept between calls.
//
// Output is a flat list of spine entries, in display order:
//
//   { type: 'adventure', adventure, depth, divergeAt, duplicateCount,
//     version }
//     One adventure's row. `divergeAt` is how many messages its branch point
//     sits after (null for a story's first scene), `duplicateCount` how many
//     files hold this exact history, `version` is { index, count } when other
//     adventures answer the same beat (null otherwise), and `story` is the
//     row's storyline - its opening message - so the surface can tell where
//     one story ends and the next begins.
//
//   { type: 'versions', depth, divergeAt, index, variants: [{ adventure,
//     continues }] }
//     Several adventures that are alternative answers to the same beat, with
//     only one shown: its own continuations follow it in the list.
//     `continues` marks a version with later scenes of its own. Emitted by
//     the folded layout (see FOLD_VERSIONS); the flat layout emits one
//     'adventure' row per version instead.
//
// depth counts adventures, not messages: 0 is a story's first scene, so
// indentation reads as "how far into this storyline".

// Trailing number in an adventure id, which is the moment the file was
// created (ids are "<something>-<ms>", and branch ids chain suffixes onto
// the parent, so the last number is always this file's own). Used only to
// order versions oldest-first; unlike a file mtime it never changes.
const CREATED_MS = /-(\d+)$/;

function createdMs(adventure) {
  const m = CREATED_MS.exec(adventure.id || '');
  return m ? Number(m[1]) : 0;
}

// The history an adventure belongs to. Adventures with no messages at all
// get a private key instead of an empty shared one: two scenes that have
// not been written yet are not versions of each other.
function pathOf(adventure) {
  const key = adventure.path_key;
  return Array.isArray(key) && key.length ? key : ['#' + adventure.id];
}

function joinPath(path) {
  return path.join('|');
}

function buildTree(summaries) {
  const root = { path: [], key: '', members: [], children: [] };
  summaries.forEach((adventure) => {
    let node = root;
    pathOf(adventure).forEach((step) => {
      let child = node.children.find((c) => c.key === step);
      if (!child) {
        child = { path: [...node.path, step], key: step, members: [], children: [] };
        node.children.push(child);
      }
      node = child;
    });
    node.members.push(adventure);
  });
  // Stable, meaningful version order: the scene as first written comes
  // first, regenerations after it in the order they were made.
  sortSubtree(root);
  return root;
}

function sortSubtree(node) {
  node.children.sort((a, b) => oldestCreated(a) - oldestCreated(b));
  node.children.forEach(sortSubtree);
}

function oldestCreated(node) {
  let best = Infinity;
  node.members.forEach((s) => { best = Math.min(best, createdMs(s)); });
  node.children.forEach((c) => { best = Math.min(best, oldestCreated(c)); });
  return best === Infinity ? 0 : best;
}

function newestCreated(node) {
  let best = -Infinity;
  node.members.forEach((s) => { best = Math.max(best, createdMs(s)); });
  node.children.forEach((c) => { best = Math.max(best, newestCreated(c)); });
  return best === -Infinity ? 0 : best;
}

// Two adventures with identical histories are the same story saved twice
// (an edit that changed nothing, a copy). Show one of them, but tell the
// caller so it can say so rather than quietly hiding a file.
function primaryMember(members, currentId) {
  return members.find((s) => s.id === currentId) || members[0];
}

function isPrefix(shortPath, longPath) {
  if (shortPath.length > longPath.length) return false;
  for (let i = 0; i < shortPath.length; i += 1) {
    if (shortPath[i] !== longPath[i]) return false;
  }
  return true;
}

// Which version of a beat to show: the one leading to the adventure being
// looked at, otherwise the most recently written storyline, which is
// normally the one last played.
function pickVariant(kids, targetPath) {
  if (targetPath) {
    const onPath = kids.find((k) => isPrefix(k.path, targetPath));
    if (onPath) return onPath;
  }
  return kids.reduce((best, k) => (newestCreated(k) > newestCreated(best) ? k : best));
}

// The scene that represents a version: the first adventure down that line.
// A version's own file normally sits right at the divergence, but a
// regenerated reply that was played on afterwards sits a few messages
// further down, under nodes that hold no scene of their own.
function firstScene(node) {
  if (node.members.length) return node;
  return node.children.length ? firstScene(node.children[0]) : null;
}

// What to do with adventures that all answer the same beat (regenerations,
// mostly): true folds them into one row you page through, false gives every
// version its own row so the whole split is visible at once. The surface
// renders either shape; this is the switch between them. Folded won: a list
// that grows a row per regeneration is unrunnable once you regenerate
// habitually, and the arrows keep every version reachable.
const FOLD_VERSIONS = true;

export function buildSpine(summaries, { currentId = null } = {}) {
  const list = Array.isArray(summaries) ? summaries : [];
  const tree = buildTree(list);
  const current = list.find((s) => s.id === currentId);
  const targetPath = current ? pathOf(current) : null;
  const entries = [];

  walkChildren(tree, 0, null, entries, { targetPath, currentId }, false);
  return entries;
}

// One adventure's row. `divergeAt` is the number of messages its branch
// point sits after, which is exactly the length of the history it shares
// with its parent.
function walkNode(node, depth, divergeAt, out, ctx, skipRow, version) {
  const hasRow = node.members.length > 0;
  // The first scene of the selected version is already on the pager row.
  if (hasRow && !skipRow) {
    out.push({
      type: 'adventure',
      adventure: primaryMember(node.members, ctx.currentId),
      duplicateCount: node.members.length,
      depth,
      divergeAt,
      version: version || null,
      // Which storyline this row belongs to (its opening message), so the
      // surface can separate one story from the next when it starts.
      story: node.path[0],
    });
  }
  // "This row answers the same beat as its siblings" travels down to the
  // first scene, then stops: anything under it continues that version. While
  // it travels, the branch point stays where the beat split, not where this
  // version's own scene happens to sit.
  walkChildren(
    node,
    hasRow ? depth + 1 : depth,
    version ? divergeAt : node.path.length,
    out,
    ctx,
    hasRow ? false : skipRow,
    hasRow ? null : version,
  );
}

function walkChildren(node, childDepth, divergeAt, out, ctx, skipRow, version) {
  const kids = node.children;
  if (!kids.length) return;
  if (kids.length === 1) {
    walkNode(kids[0], childDepth, divergeAt, out, ctx, skipRow, version);
    return;
  }
  // Children of the empty prefix are unrelated scenes, not versions of
  // anything - they share no history, so they get their own rows. A
  // pending "skip the first scene" flag is dropped here: the scene it
  // refers to is a single line, and fanning out would skip the wrong row.
  if (node.path.length === 0) {
    kids.forEach((k) => walkNode(k, childDepth, null, out, ctx, false));
    return;
  }
  const scenes = kids.map(firstScene);
  const selected = pickVariant(kids, ctx.targetPath);
  const selectedScene = scenes[kids.indexOf(selected)];

  if (FOLD_VERSIONS) {
    // A version with no scene anywhere under it can't be put on a row, so
    // show the divergence as an ordinary fan-out instead.
    if (selectedScene && !scenes.some((s) => !s)) {
      out.push({
        type: 'versions',
        depth: childDepth,
        index: kids.indexOf(selected),
        divergeAt,
        story: node.path[0],
        variants: scenes.map((scene) => ({
          adventure: primaryMember(scene.members, ctx.currentId),
          duplicateCount: scene.members.length,
          continues: scene.children.length > 0,
        })),
      });
      walkNode(selected, childDepth, divergeAt, out, ctx, true, null);
      return;
    }
  }

  // One row per version, side by side at the same depth, each carrying its
  // number so the split stays legible. Each version's own continuations
  // follow it underneath.
  kids.forEach((kid, i) => {
    walkNode(kid, childDepth, divergeAt, out, ctx, false, { index: i, count: kids.length });
  });
}

// The alternative versions of the beat an adventure's LAST message answers
// - what the play stage's swipe pager pages through. In tree terms: the
// children of the node one step above the adventure's own history each
// carry a different reply to the same shared past, so those children are
// the versions, represented by the first scene down their line (which may
// sit further down when a version was played on). Returns null when the
// adventure stands alone at its beat - nothing to page through.
export function versionsOf(summaries, id) {
  const list = Array.isArray(summaries) ? summaries : [];
  const target = list.find((s) => s.id === id);
  if (!target) return null;
  const path = pathOf(target);
  if (!path.length) return null;
  const root = buildTree(list);
  let parent = root;
  for (let i = 0; i < path.length - 1; i += 1) {
    parent = parent.children.find((c) => c.key === path[i]);
    if (!parent) return null;
  }
  if (parent.children.length < 2) return null;
  const index = parent.children.findIndex((c) => c.key === path[path.length - 1]);
  if (index === -1) return null;
  const variants = parent.children.map((child) => {
    const scene = firstScene(child);
    return {
      adventure: primaryMember(scene.members, id),
      duplicateCount: scene.members.length,
      // A version the player went on with carries later scenes: paging to
      // it switches storyline, not just the one reply.
      continues: scene.children.length > 0,
    };
  });
  return { variants, index };
}

// Adventures that are the same story as `id` (identical message history).
// Used by the delete dialog: deleting one file of a pair shouldn't look
// like it removed the story.
export function duplicatesOf(summaries, id) {
  const list = Array.isArray(summaries) ? summaries : [];
  const target = list.find((s) => s.id === id);
  if (!target) return [];
  const path = joinPath(pathOf(target));
  return list.filter((s) => s.id !== id && joinPath(pathOf(s)) === path);
}
