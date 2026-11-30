'use strict';
// The HeyGen part, as the job runner (src/job) loads it: avatar list (free) and avatar clips (HeyGen credits, after a yes).
const { listAvatars } = require('./avatars.js');
const { estimate, makeAvatarClips } = require('./clips.js');
module.exports = { listAvatars, estimate, makeAvatarClips };
