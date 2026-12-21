// XTC (Exclude Top Choices) is llama.cpp's dedicated variety sampler: with
// a chance of xtc_probability it deletes the most-probable token(s) above
// xtc_threshold before sampling (always leaving one token at the threshold
// so output stays coherent), forcing the model off its most-worn path.
// It's built for exactly the "keeps generating the same shape of answer"
// problem, and llama.cpp's own docs explicitly recommend it only for
// creative/narrative generation and advise against it where accuracy
// matters - hence the two presets below rather than one global setting.
//
// This is the single source of truth for both values, imported by the
// generation logic (generate.js, chat.js) and the params UI so they never
// drift apart.

// Sampler settings for narrative/creative generation vs structured
// (variable checks, classification) output. Beyond XTC, this also tunes
// min_keep and top_n_sigma - both turned out to matter more than XTC's
// own threshold once the failure mode was clearer:
//
// - min_keep guarantees a minimum number of candidate tokens survive
//   EVERY filtering stage (top_k, typ_p, top_p, min_p) - not just XTC's
//   own stage. Default is 0 (effectively 1): if min_p or top_p collapses
//   the pool to a single token before the chain reaches XTC, XTC has
//   nothing left to work with regardless of its own settings. Forcing a
//   higher floor keeps real alternatives alive all the way through.
// - top_n_sigma filters in LOGIT space (tokens within N standard
//   deviations of the max logit) rather than probability space like
//   top_p/min_p. This matters specifically for models using final-logit
//   softcapping (a tanh bound on raw logits before softmax, as in Gemma):
//   a probability-space threshold interacts with a softcapped
//   distribution differently than it would with raw logits, while a
//   logit-space filter isn't thrown off the same way. It also runs
//   earlier in the default chain (before top_k), shaping the pool before
//   the probability-space filters even see it.
//
// Deliberately NOT touching final_logit_softcapping via --override-kv:
// that's a trained hyperparameter, not a sampling knob, and pushing it
// off its trained value tends to degrade coherence rather than add
// useful variety - not a lever worth pulling here.
//
// "Smooth sampling" / quadratic sampling isn't implemented in llama.cpp's
// server (that's a text-generation-webui/oobabooga feature) - not
// available here. adaptive-p is real but very recently merged upstream
// (ggml-org/llama.cpp#17927); only relevant if your build includes it.

export const NARRATIVE_XTC = {
  xtc_probability: 0.7,
  xtc_threshold: 0.02,
  min_keep: 5,       // force at least 5 candidates to survive top_k/top_p/min_p before xtc/temperature run
  top_n_sigma: 1.5,  // logit-space filter, less sensitive to softcapped logit compression than top_p/min_p
};
export const STRUCTURED_XTC = {
  xtc_probability: 0, xtc_threshold: 0.1, min_keep: 0, top_n_sigma: -1, // -1 = disabled
}; // deterministic-leaning: no forced diversity floor, no logit-space filtering

// Refinement apply passes (refineDraft) rewrite an existing draft: the model
// is handed text and told to fix ONLY the quoted findings, keeping everything
// else word-for-word. That task is mostly *copying* - the correct token is
// almost always the most-probable one - so running NARRATIVE_XTC here (0.7
// chance of banning every token above 2% probability) fights the task itself:
// the model gets forced off the right word most of the time and the errors
// compound across passes into drift/gibberish. This preset keeps a trace of
// variety so rewrites aren't fully deterministic, but roughly half the XTC
// trigger rate and a threshold that only bans clearly-dominant tokens.
// Paired with a lower temperature at the call site (0.7 vs 1.0).
export const REWRITE_XTC = {
  xtc_probability: 0.3,
  xtc_threshold: 0.1,
  min_keep: 3,       // milder floor than narrative: rewrites should stay close to the source text
  top_n_sigma: -1,   // disabled: logit-space filtering is a narrative-variety tool, not a rewriting one
};
