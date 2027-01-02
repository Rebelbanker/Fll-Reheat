#!/bin/bash
# run.sh name...  : simulate in parallel, then draw contact strips
export MESA_SHADER_CACHE_DIR=/tmp/fp/cache MESA_SHADER_CACHE_MAX_SIZE=500M VK_ICD_FILENAMES=/opt/lavapipe/lvp_icd.json
cd /tmp/fp/dawn; for k in "$@"; do (timeout 580 node sim.mjs $k.json /tmp/fp/out-$k > $k.log 2>&1; tail -qn 1 $k.log; cd /home/claude/fire; python3 look.py /tmp/fp/out-$k $k.png) & done; wait
