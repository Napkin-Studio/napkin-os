set -e
cd /tmp/claude-0/s/526803119763/scratchpad
rm -f seg2_*.mp4
for d in title A room C end; do ffmpeg -loglevel error -y -framerate 30 -i fr2_$d/f%05d.png -c:v libx264 -crf 18 -pix_fmt yuv420p -vf "scale=1920:1080" seg2_$d.mp4; done
printf "file 'seg2_title.mp4'\nfile 'seg2_A.mp4'\nfile 'seg2_room.mp4'\nfile 'seg2_C.mp4'\nfile 'seg2_end.mp4'\n" > list2.txt
ffmpeg -loglevel error -y -f concat -safe 0 -i list2.txt -c copy set-demo-v2.mp4
