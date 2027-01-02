#!/bin/sh
# run.sh "ship ship ..." view view ...   builds and draws several ships at once
L="$1"; shift
for n in $L; do (/home/claude/bl/bin/python preview.py $n /tmp/ships "$@" > /tmp/ships/$n.log 2>&1; grep -E "^version|Error|error|line|^done" /tmp/ships/$n.log | sed "s/^/$n: /") & done; wait
