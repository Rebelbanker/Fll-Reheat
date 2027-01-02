import rasterio,numpy as np
from scipy import ndimage
from rasterio.transform import rowcol
d=rasterio.open('/root/nv/dem20.tif'); z=d.read(1); print((z<-9000).sum(),z.shape)
# Lake Mead at its height of February 1986 (about 1,210 ft), closed at Hoover Dam
L=368.6
r0,c0=rowcol(d.transform,-115.0,36.60); r1,c1=rowcol(d.transform,-113.3,35.60)
s=z[r0:r1,c0:c1]; low=s<L
dr,dc=rowcol(d.transform,-114.7377,36.0161); dr-=r0;dc-=c0
yy,xx=np.ogrid[:s.shape[0],:s.shape[1]]
rl=lambda la:rowcol(d.transform,-114,la)[0]-r0
cl=lambda lo:rowcol(d.transform,lo,36)[1]-c0
low[(yy>=rl(36.0165))&(xx<cl(-114.6))]=False; low[rl(35.93):]=False
lab,n=ndimage.label(low); sr,sc=rowcol(d.transform,-114.48,36.14)
k=lab[sr-r0,sc-c0]; m=lab==k
print('mead km2',m.sum()*(111320/5400)**2*.8077/1e6,'level now',np.median(s[m&(s<s[sr-r0,sc-c0]+.3)]),'touches S edge',m[-1].any(),'below dam in',m[dr+30,dc-30:dc+30].any())
s[m]=L
mask=np.zeros(z.shape,'uint8'); mask[r0:r1,c0:c1]=m
# Ground below sea level would be drawn and treated as sea: everything under 60 m is squeezed into 2 to 60 m (Death Valley floor -86 m -> 2 m)
lo=float(z.min()); w=z<60; print('lowest',lo,'km2 under 0',(z<0).sum()*.000342)
z[w]=2+(z[w]-lo)*58/(60-lo)
p=d.profile
with rasterio.open('/root/nv/dem_game.tif','w',**p) as o:o.write(z,1)
p.update(dtype='uint8',nodata=None)
with rasterio.open('/root/nv/mead86.tif','w',**p) as o:o.write(mask,1)
