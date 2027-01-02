import json,random,sys
def mk(name,voxel,buoy,smoke,life,frames,every,warm,seed=5,hr=3,turb=5,wind=0):
    r=random.Random(seed); S=[]
    for i in range(8):
        x=r.uniform(-2.1,2.1); z=r.uniform(-.9,.9); big=r.uniform(.35,.85)
        S.append(dict(shape='sphere',position=[round(x,2),round(r.uniform(.25,1.0),2),round(z,2)],size=[big,big*.55,big],flame=1,heatRate=round(r.uniform(6,13),1),smokeRate=round(r.uniform(.3,.9),2),flicker=round(r.uniform(.3,.9),2)))
    c=dict(voxel=voxel,frames=frames,warm=warm,every=every,box=dict(lo=[-7,0,-5],hi=[7,13,5]),
      simulation=dict(buoyancy=buoy,smokeWeight=.1,velocityDamping=.08,cooling=.55,dissipation=.12,vorticity=5,seed=seed),
      flame=dict(lifespan=life,heatRate=hr,smokeRate=smoke,expansionRate=.4),sources=S,
      forces=[dict(type='turbulence',strength=turb,scale=.5),dict(type='turbulence',strength=turb*.7,scale=1.4)],colliders=[])
    json.dump(c,open(name+'.json','w'))
mk('b',.14,11,4.5,.75,3,20,180)
mk('c',.14,15,7,.9,3,20,180,seed=9,turb=8)
def v2(name,base,**k):
    c=json.load(open(base+'.json')); 
    for p,v in k.items():
        a,b=p.split('__') if '__' in p else (p,None)
        if b: c[a][b]=v
        else: c[a]=v
    json.dump(c,open(name+'.json','w'))
B=dict(voxel=.14,frames=3,warm=130,every=15,simulation__dissipation=.9,box=dict(lo=[-5,0,-5],hi=[5,10,5]))
T=lambda a,b:[dict(type='turbulence',strength=a,scale=.5),dict(type='turbulence',strength=b,scale=1.6)]
v2('d','b',**B,flame__lifespan=1.25,flame__smokeRate=5,simulation__buoyancy=9,forces=T(2,2.5))
v2('e','b',**B,flame__lifespan=1.5,flame__smokeRate=6,simulation__buoyancy=7,flame__heatRate=4,forces=T(1.5,4)+[dict(type='vortex',center=[0,0,0],vector=[0,1,0],strength=1.5,scale=3.5,lift=1,inward=3)])
v2('final','b',voxel=.1,frames=76,warm=150,every=3,maxVoxels=8000000,box=dict(lo=[-5,0,-4],hi=[5,10,4]),simulation__dissipation=.8,simulation__vorticity=3.5,
  flame__lifespan=1.3,flame__smokeRate=5.5,simulation__buoyancy=9,flame__heatRate=3.4,forces=T(2.5,3)+[dict(type='vortex',center=[0,0,0],vector=[0,1,0],strength=.8,scale=3.5,lift=1,inward=2)])
