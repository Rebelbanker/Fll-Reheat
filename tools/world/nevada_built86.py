# Which ground was built on in 1986? A classifier taught on Landsat 5 of June 2011 against today's land cover, then asked about June 1986.
import rasterio,numpy as np,glob,re
from rasterio.windows import from_bounds
from rasterio.warp import reproject,Resampling,transform_bounds
from scipy import ndimage as ni
from sklearn.ensemble import HistGradientBoostingClassifier
BOX=(-115.50,35.84,-114.72,36.48)
D='/root/nv/l5/'
ESUN=[1958,1827,1551,1036,214.9,80.65]
def toa(pref):
    m=open(glob.glob(D+pref+'*MTL.txt')[0]).read(); out=[]
    for b in (1,2,3,4,5,7):
        f=glob.glob(D+pref+f'*_B{b}.TIF')[0]; d=rasterio.open(f)
        bb=transform_bounds('EPSG:4326',d.crs,*BOX); w=from_bounds(*bb,d.transform).round_offsets().round_lengths()
        a=d.read(1,window=w).astype('float32'); tf=d.window_transform(w)
        mu=float(re.search(rf'REFLECTANCE_MULT_BAND_{b} = (\S+)',m)[1]); ad=float(re.search(rf'REFLECTANCE_ADD_BAND_{b} = (\S+)',m)[1]); se=float(re.search(r'SUN_ELEVATION = (\S+)',m)[1])
        out.append((a*mu+ad)/np.sin(np.radians(se)))
    return np.stack(out),tf,d.crs
a11,t11,crs=toa('LT05_L1TP_039035_20110611'); a86,t86,_=toa('LT05_L1TP_039035_19860606')
if t11!=t86 or a11.shape!=a86.shape:
    z=np.zeros_like(a11); reproject(a86,z,src_transform=t86,src_crs=crs,dst_transform=t11,dst_crs=crs,resampling=Resampling.nearest); a86=z
wc=np.zeros(a11.shape[1:],'float32')
for f in glob.glob('/root/nv/wc/*W117*'):
    d=rasterio.open(f); bb=transform_bounds('EPSG:4326','EPSG:4326',*BOX)
    try: w=from_bounds(max(bb[0],d.bounds.left),max(bb[1],d.bounds.bottom),min(bb[2],d.bounds.right),min(bb[3],d.bounds.top),d.transform)
    except Exception: continue
    if w.height<=1 or w.width<=1: continue
    w=w.round_offsets().round_lengths(); q=(d.read(1,window=w)==50).astype('float32'); z=np.zeros_like(wc)
    reproject(q,z,src_transform=d.window_transform(w),src_crs=d.crs,dst_transform=t11,dst_crs=crs,resampling=Resampling.average); wc=np.maximum(wc,z)
# bring 1986 to 2011's scale on ground that has stayed desert
des=(ni.maximum_filter(wc,9)==0)
for b in range(6):
    p=np.polyfit(a86[b][des][::7],a11[b][des][::7],1); r=abs(np.polyval(p,a86[b])-a11[b]); ok=des&(r<np.quantile(r[des],.7)); p=np.polyfit(a86[b][ok][::7],a11[b][ok][::7],1); a86[b]=np.polyval(p,a86[b]); print('band',b,p.round(3))
def feat(a):
    L=[*a,(a[3]-a[2])/(a[3]+a[2]+.01),(a[4]-a[3])/(a[4]+a[3]+.01)]
    for x in (a[2],a[3],a[4],L[6]):
        m=ni.uniform_filter(x,7); L+= [m,np.sqrt(np.maximum(ni.uniform_filter(x*x,7)-m*m,0))]
        m=ni.uniform_filter(x,15); L+= [np.sqrt(np.maximum(ni.uniform_filter(x*x,15)-m*m,0))]
    return np.stack(L,-1)
F11=feat(a11); y=wc>.5; amb=(wc>.1)&(wc<.5)
rng=np.random.default_rng(1); ix=np.flatnonzero(~amb.ravel()); ix=rng.choice(ix,260000,replace=False); tr,te=ix[:200000],ix[200000:]
c=HistGradientBoostingClassifier(max_iter=200,learning_rate=.1).fit(F11.reshape(-1,F11.shape[-1])[tr],y.ravel()[tr])
p=c.predict(F11.reshape(-1,F11.shape[-1])[te]); print('accuracy 2011',(p==y.ravel()[te]).mean(),'recall',p[y.ravel()[te]].mean())
P=c.predict_proba(feat(a86).reshape(-1,F11.shape[-1]))[:,1].reshape(y.shape)
P=ni.gaussian_filter(P,2); b86=P>.5
b86=ni.binary_opening(b86,iterations=2); b86=ni.binary_closing(b86,iterations=4)
lab,n=ni.label(b86); sz=ni.sum(b86,lab,range(1,n+1)); b86=np.isin(lab,1+np.flatnonzero(sz>40))
print('built km2 now',y.sum()*.0009,'1986',b86.sum()*.0009, 'both',(b86&y).sum()*.0009)
with rasterio.open('/root/nv/built86.tif','w',driver='GTiff',height=y.shape[0],width=y.shape[1],count=5,dtype='float32',crs=crs,transform=t11,compress='deflate') as o:
    o.write(b86.astype('float32'),1); o.write(wc,2)
    for k in range(3): o.write(a86[k].astype('float32'),3+k)
from PIL import Image
rgb=lambda a:(np.clip(np.stack([a[2],a[1],a[0]],-1)/.45,0,1)**.5*255).astype('uint8')
A,B=rgb(a86),rgb(a11); e=b86^ni.binary_erosion(b86); A2=A.copy(); A2[e]=[255,0,0]
Image.fromarray(np.hstack([A2,B])).resize((2000,int(2000*A.shape[0]/A.shape[1]/2))).save('/root/nv/built86.png')
