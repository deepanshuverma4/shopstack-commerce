// ShopStack core. In-memory = honest mock data layer (resets on restart).
// Production: PostgreSQL, Redis cart/rate-limit, Razorpay/Stripe webhooks,
// S3 images, BullMQ/SQS jobs, SES/SendGrid mail.
import { createHmac, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
const SECRET = process.env.AUTH_SECRET || 'dev-only-secret-change-me';
export const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'whsec_demo_shopstack';
export const ORDER_FLOW = ['placed','packed','shipped','out_for_delivery','delivered'];
export const FREE_SHIPPING_THRESHOLD = 999, SHIPPING_FEE = 79, LOW_STOCK_THRESHOLD = 3;
const CODES = {400:'validation_error',401:'unauthorized',403:'forbidden',404:'not_found',409:'conflict',429:'rate_limited'};
export const err = (s,m,c)=>Object.assign(new Error(m),{status:s,code:c||CODES[s]||'error'});
const now=()=>new Date().toISOString(), isEmail=e=>/.+@.+\..+/.test(e||''), money=n=>Math.round(n*100)/100;
export function createDb(){return{products:new Map(),carts:new Map(),orders:new Map(),users:new Map(),
 wishlists:new Map(),reviews:[],coupons:new Map(),returns:new Map(),notifications:[],auditLog:[],jobs:[],
 webhookEvents:new Map(),metrics:{searches:0,productViews:0,cartAdds:0,checkouts:0,wishlistAdds:0}};}

/* Auth: scrypt + HMAC token (TenantFlow style) */
export const hashPw=(pw,salt=randomUUID())=>`${salt}:${scryptSync(pw,salt,32).toString('hex')}`;
export function verifyPw(pw,stored){const[salt,hex]=String(stored||'').split(':');if(!salt||!hex)return false;
 const a=Buffer.from(hex,'hex'),b=scryptSync(pw||'',salt,32);return a.length===b.length&&timingSafeEqual(a,b);}
export function signToken(u){const body=Buffer.from(JSON.stringify({sub:u.id,role:u.role,email:u.email,exp:Date.now()+7*864e5})).toString('base64url');
 return `${body}.${createHmac('sha256',SECRET).update(body).digest('base64url')}`;}
export function verifyToken(t){const[body,sig]=String(t||'').split('.');if(!body||!sig)return null;
 const exp=createHmac('sha256',SECRET).update(body).digest('base64url');
 const a=Buffer.from(sig),b=Buffer.from(exp);if(a.length!==b.length||!timingSafeEqual(a,b))return null;
 try{const p=JSON.parse(Buffer.from(body,'base64url').toString());return p.exp>Date.now()?p:null;}catch{return null;}}
export const publicUser=u=>({id:u.id,name:u.name,email:u.email,role:u.role,createdAt:u.createdAt});
function createUser(db,{name,email,password,role='customer'}){const u={id:randomUUID(),name,email:email.toLowerCase(),role,
 passwordHash:hashPw(password),addresses:[],createdAt:now()};db.users.set(u.id,u);return u;}
export function register(db,{name,email,password}={}){
 if(!name?.trim()||!isEmail(email)||(password||'').length<8)throw err(400,'name, valid email and password >= 8 chars required');
 if([...db.users.values()].some(u=>u.email===email.toLowerCase()))throw err(409,'email already registered');
 const u=createUser(db,{name:name.trim(),email,password}); // role never from input
 return{user:publicUser(u),token:signToken(u)};}
export function login(db,{email,password}={}){
 const u=[...db.users.values()].find(x=>x.email===String(email||'').toLowerCase());
 if(!u||!verifyPw(password||'',u.passwordHash))throw err(401,'invalid credentials');
 return{user:publicUser(u),token:signToken(u)};}
export function userFromToken(db,t){const p=verifyToken(t);return p?db.users.get(p.sub)||null:null;}

/* Audit / notifications / jobs */
export function audit(db,actor,action,entity,details={}){const e={id:randomUUID(),actor:actor||'system',action,entity,details,at:now()};db.auditLog.push(e);return e;}
export const listAudit=(db,limit=100)=>db.auditLog.slice(-limit).reverse();
export function notify(db,userId,type,title,message,meta={}){if(!userId)return null;
 const n={id:randomUUID(),userId,type,title,message,meta,read:false,createdAt:now()};db.notifications.push(n);return n;}
export const listNotifications=(db,uid)=>db.notifications.filter(n=>n.userId===uid).slice().reverse();
export function markNotificationRead(db,uid,id){const n=db.notifications.find(x=>x.id===id&&x.userId===uid);
 if(!n)throw err(404,'notification not found');n.read=true;return n;}
export function markAllNotificationsRead(db,uid){let c=0;for(const n of db.notifications)if(n.userId===uid&&!n.read){n.read=true;c++;}return{updated:c};}
export function enqueueJob(db,type,payload={}){const j={id:randomUUID(),type,payload,status:'queued',attempts:0,createdAt:now(),processedAt:null,result:null};db.jobs.push(j);return j;}
export const listJobs=(db,limit=100)=>db.jobs.slice(-limit).reverse();
// Simulated worker (prod: BullMQ/SQS + real email). Records what would send.
export function processJobs(db,{limit=50}={}){const done=[];
 for(const j of db.jobs.filter(x=>x.status==='queued').slice(0,limit)){j.attempts++;j.status='done';j.processedAt=now();
  j.result={order_confirmation_email:`mock email to ${j.payload.email||'customer'} for order ${j.payload.orderId}`,
   low_stock_alert:`mock alert: ${j.payload.name} stock=${j.payload.stock}`,
   shipment_update:`mock shipment update order ${j.payload.orderId}: ${j.payload.status}`,
   refund_processed:`mock refund notice order ${j.payload.orderId}: ₹${j.payload.amount}`}[j.type]||`mock job ${j.type} processed`;
  done.push(j);}return{processed:done.length,jobs:done};}

/* Catalog */
export function addProduct(db,{name,category,price,stock=0,rating=0,description=''}={},actor){
 if(!name?.trim()||!category?.trim()||!(Number(price)>=0)||!(Number(stock)>=0))throw err(400,'name, category, price >= 0 and stock >= 0 required');
 const p={id:randomUUID(),name:name.trim(),category:category.trim().toLowerCase(),price:money(Number(price)),
  stock:Math.floor(Number(stock)),rating:Number(rating)||0,reviewCount:0,
  description:description||`${name} — quality checked, 1-year warranty.`,createdAt:now()};
 db.products.set(p.id,p);if(actor)audit(db,actor,'product.create',p.id,{name:p.name,price:p.price});return p;}
export function getProduct(db,id){const p=db.products.get(id);if(!p)throw err(404,'product not found');return p;}
export function searchProducts(db,{q='',category,minPrice,maxPrice,minRating,inStock,sort='name',page=1,limit=9}={}){
 db.metrics.searches++;page=Math.max(1,Math.floor(Number(page)||1));limit=Math.min(50,Math.max(1,Math.floor(Number(limit)||9)));
 const needle=String(q).toLowerCase();
 let rows=[...db.products.values()].filter(p=>(p.name.toLowerCase().includes(needle)||p.description.toLowerCase().includes(needle))
  &&(!category||p.category===category)&&(minPrice==null||minPrice===''||p.price>=Number(minPrice))
  &&(maxPrice==null||maxPrice===''||p.price<=Number(maxPrice))&&(minRating==null||minRating===''||p.rating>=Number(minRating))
  &&(!(inStock==='true'||inStock===true)||p.stock>0));
 const sorters={name:(a,b)=>a.name.localeCompare(b.name),price_asc:(a,b)=>a.price-b.price,price_desc:(a,b)=>b.price-a.price,rating:(a,b)=>b.rating-a.rating,stock:(a,b)=>b.stock-a.stock};
 rows.sort(sorters[sort]||sorters.name);const total=rows.length;
 return{data:rows.slice((page-1)*limit,page*limit),total,page,limit,pages:Math.max(1,Math.ceil(total/limit)),
  categories:[...new Set([...db.products.values()].map(p=>p.category))].sort()};}
export function productDetail(db,id){const p=getProduct(db,id);db.metrics.productViews++;return{...p,reviews:listReviews(db,id)};}

/* Wishlist */
const wset=(db,uid)=>{if(!db.wishlists.has(uid))db.wishlists.set(uid,new Set());return db.wishlists.get(uid);};
export const listWishlist=(db,uid)=>({items:[...wset(db,uid)].map(id=>db.products.get(id)).filter(Boolean)});
export function addToWishlist(db,uid,pid){getProduct(db,pid);const s=wset(db,uid);
 if(!s.has(pid)){s.add(pid);db.metrics.wishlistAdds++;}return listWishlist(db,uid);}
export function removeFromWishlist(db,uid,pid){wset(db,uid).delete(pid);return listWishlist(db,uid);}
export const toggleWishlist=(db,uid,pid)=>wset(db,uid).has(pid)?removeFromWishlist(db,uid,pid):addToWishlist(db,uid,pid);

/* Reviews */
export const listReviews=(db,pid)=>db.reviews.filter(r=>r.productId===pid).slice().reverse();
export function createReview(db,user,pid,{stars,title='',body=''}={}){
 const p=getProduct(db,pid);stars=Number(stars);
 if(!Number.isInteger(stars)||stars<1||stars>5)throw err(400,'stars must be an integer 1-5');
 if(!String(body).trim()&&!String(title).trim())throw err(400,'review title or body required');
 const verifiedPurchase=[...db.orders.values()].some(o=>o.userId===user.id&&o.items.some(i=>i.productId===pid));
 const review={id:randomUUID(),productId:pid,userId:user.id,author:user.name,stars,
  title:String(title).trim(),body:String(body).trim(),verifiedPurchase,createdAt:now()};
 db.reviews.push(review);const all=listReviews(db,pid);
 p.reviewCount=all.length;p.rating=money(all.reduce((s,r)=>s+r.stars,0)/all.length);
 return{review,rating:p.rating,reviewCount:p.reviewCount};}

/* Coupons */
export function createCoupon(db,{code,type,value,maxDiscount,minOrder=0,expiresAt,usageLimit}={},actor){
 code=String(code||'').trim().toUpperCase();
 if(!code||!['percent','flat'].includes(type)||!(Number(value)>0))throw err(400,'code, type percent|flat and value > 0 required');
 if(type==='percent'&&Number(value)>100)throw err(400,'percent value must be <= 100');
 if(db.coupons.has(code))throw err(409,'coupon code already exists');
 const c={code,type,value:Number(value),maxDiscount:maxDiscount==null?null:Number(maxDiscount),
  minOrder:Number(minOrder)||0,expiresAt:expiresAt||null,usageLimit:usageLimit==null?null:Number(usageLimit),
  usedCount:0,active:true,createdAt:now()};
 db.coupons.set(code,c);if(actor)audit(db,actor,'coupon.create',code,{type,value:c.value});return c;}
export function validateCoupon(db,code,subtotal){
 const c=db.coupons.get(String(code||'').trim().toUpperCase());
 if(!c||!c.active)throw err(404,'coupon not found','coupon_invalid');
 if(c.expiresAt&&new Date(c.expiresAt)<new Date())throw err(400,'coupon expired','coupon_expired');
 if(c.usageLimit!=null&&c.usedCount>=c.usageLimit)throw err(400,'coupon usage limit reached','coupon_exhausted');
 if(subtotal<c.minOrder)throw err(400,`coupon needs minimum order ₹${c.minOrder}`,'coupon_min_order');
 let d=c.type==='percent'?subtotal*c.value/100:c.value;
 if(c.maxDiscount!=null)d=Math.min(d,c.maxDiscount);
 return{coupon:c,discount:money(Math.min(d,subtotal))};}
export const listCoupons=db=>[...db.coupons.values()].filter(c=>c.active&&(!c.expiresAt||new Date(c.expiresAt)>=new Date()));

/* Cart */
export function getCart(db,id){if(!db.carts.has(id))db.carts.set(id,{id,items:new Map(),couponCode:null});return db.carts.get(id);}
export function cartView(db,id){const cart=getCart(db,id);
 const items=[...cart.items.entries()].map(([productId,qty])=>{const p=db.products.get(productId);
  return{productId,name:p.name,category:p.category,price:p.price,qty,stock:p.stock,lineTotal:money(p.price*qty)};});
 const subtotal=money(items.reduce((s,i)=>s+i.lineTotal,0));
 let discount=0,coupon=null,couponError=null;
 if(cart.couponCode&&subtotal>0){try{const v=validateCoupon(db,cart.couponCode,subtotal);
  discount=v.discount;coupon={code:v.coupon.code,type:v.coupon.type,value:v.coupon.value};}
  catch(e){couponError=e.message;}}
 const shipping=subtotal===0||subtotal-discount>=FREE_SHIPPING_THRESHOLD?0:SHIPPING_FEE;
 return{id,items,subtotal,discount,coupon,couponError,shipping,total:money(subtotal-discount+shipping),
  freeShippingThreshold:FREE_SHIPPING_THRESHOLD,amountToFreeShipping:Math.max(0,money(FREE_SHIPPING_THRESHOLD-(subtotal-discount)))};}
const validQty=q=>{q=Number(q);if(!Number.isInteger(q)||q<1)throw err(400,'qty must be an integer >= 1');return q;};
export function addToCart(db,cartId,pid,qty=1){const p=getProduct(db,pid);qty=validQty(qty);
 const cart=getCart(db,cartId),next=(cart.items.get(pid)||0)+qty;
 if(next>p.stock)throw err(409,`only ${p.stock} in stock`);
 cart.items.set(pid,next);db.metrics.cartAdds++;return cartView(db,cartId);}
export function updateCartItem(db,cartId,pid,qty){const p=getProduct(db,pid);qty=validQty(qty);
 if(qty>p.stock)throw err(409,`only ${p.stock} in stock`);
 getCart(db,cartId).items.set(pid,qty);return cartView(db,cartId);}
export function removeCartItem(db,cartId,pid){getCart(db,cartId).items.delete(pid);return cartView(db,cartId);}
export function applyCouponToCart(db,cartId,code){const v=cartView(db,cartId);
 if(!v.items.length)throw err(400,'cart is empty');
 validateCoupon(db,code,v.subtotal);getCart(db,cartId).couponCode=String(code).trim().toUpperCase();
 return cartView(db,cartId);}
export function removeCouponFromCart(db,cartId){getCart(db,cartId).couponCode=null;return cartView(db,cartId);}

/* Addresses */
export function addAddress(db,user,{label='Home',line1,city,state='',pincode,phone=''}={}){
 if(!line1?.trim()||!city?.trim()||!/^\d{6}$/.test(String(pincode||'')))throw err(400,'line1, city and 6-digit pincode required');
 const a={id:randomUUID(),label,line1:line1.trim(),city:city.trim(),state:String(state).trim(),
  pincode:String(pincode),phone:String(phone).trim(),isDefault:user.addresses.length===0,createdAt:now()};
 user.addresses.push(a);return a;}
export const listAddresses=user=>user.addresses;
export function deleteAddress(db,user,id){const before=user.addresses.length;
 user.addresses=user.addresses.filter(a=>a.id!==id);
 if(user.addresses.length===before)throw err(404,'address not found');
 if(user.addresses.length&&!user.addresses.some(a=>a.isDefault))user.addresses[0].isDefault=true;
 return{deleted:id,addresses:user.addresses};}

/* Checkout & orders */
export function checkoutMock(db,cartId,{customer,payment='mock_card',user=null,couponCode,address,addressId}={}){
 if(couponCode)applyCouponToCart(db,cartId,couponCode);
 const view=cartView(db,cartId);
 if(!view.items.length)throw err(400,'cart is empty');
 if(view.couponError)throw err(400,view.couponError,'coupon_invalid');
 const cust=customer||(user?{name:user.name,email:user.email}:null);
 if(!cust?.name||!isEmail(cust.email))throw err(400,'customer name/email required (or log in)');
 let shipAddress=address||null;
 if(addressId){shipAddress=user?.addresses.find(a=>a.id===addressId)||null;
  if(!shipAddress)throw err(404,'address not found');}
 else if(address&&user&&address.save!==false)shipAddress=addAddress(db,user,address);
 else if(address&&(!address.line1||!address.city||!/^\d{6}$/.test(String(address.pincode||''))))
  throw err(400,'address line1, city and 6-digit pincode required');
 // Validate every line before reserving any stock (no partial orders).
 // Prod: single DB transaction / UPDATE ... WHERE stock >= qty.
 for(const i of view.items)if(i.qty>db.products.get(i.productId).stock)
  throw err(409,`${i.name} out of stock`);
 for(const i of view.items){const p=db.products.get(i.productId);p.stock-=i.qty;
  if(p.stock<=LOW_STOCK_THRESHOLD)enqueueJob(db,'low_stock_alert',{productId:p.id,name:p.name,stock:p.stock});}
 if(view.coupon)db.coupons.get(view.coupon.code).usedCount++;
 const order={id:randomUUID(),userId:user?.id||null,customer:cust,items:view.items,
  subtotal:view.subtotal,discount:view.discount,coupon:view.coupon,shipping:view.shipping,total:view.total,
  payment,paymentStatus:'paid_mock',status:'placed',address:shipAddress,returnStatus:null,refund:null,
  timeline:[{status:'placed',at:now(),note:'Order placed, mock payment captured'}],createdAt:now()};
 db.orders.set(order.id,order);db.carts.delete(cartId);db.metrics.checkouts++;
 enqueueJob(db,'order_confirmation_email',{orderId:order.id,email:cust.email,total:order.total});
 notify(db,order.userId,'order_placed','Order placed',`Order ${order.id.slice(0,8)} confirmed · ₹${order.total}`,{orderId:order.id});
 return order;}
export const listOrders=(db,user)=>[...db.orders.values()]
 .filter(o=>user.role==='admin'||o.userId===user.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
export function getOrderFor(db,id,user){const o=db.orders.get(id);if(!o)throw err(404,'order not found');
 if(o.userId&&user?.role!=='admin'&&o.userId!==user?.id)throw err(403,'not your order');return o;}
export function advanceOrder(db,orderId,{to,actor}={}){
 const o=db.orders.get(orderId);if(!o)throw err(404,'order not found');
 const next=ORDER_FLOW[ORDER_FLOW.indexOf(o.status)+1];
 if(!next)throw err(409,`order already ${o.status}; no further transition`);
 if(to&&to!==next)throw err(409,`invalid transition ${o.status} -> ${to}; next allowed is ${next}`,'invalid_transition');
 o.status=next;o.timeline.push({status:next,at:now(),note:`Status updated to ${next.replaceAll('_',' ')}`});
 if(next==='shipped'||next==='out_for_delivery')enqueueJob(db,'shipment_update',{orderId:o.id,status:next});
 if(next==='shipped')notify(db,o.userId,'order_shipped','Order shipped',`Order ${o.id.slice(0,8)} is on its way`,{orderId:o.id});
 if(next==='delivered')notify(db,o.userId,'order_delivered','Order delivered',`Order ${o.id.slice(0,8)} delivered. Enjoy!`,{orderId:o.id});
 if(actor)audit(db,actor,'order.advance',o.id,{to:next});
 return o;}

/* Returns / refunds */
export function requestReturn(db,user,orderId,{reason='',productIds}={}){
 const o=getOrderFor(db,orderId,user);
 if(o.status!=='delivered')throw err(409,'returns are only allowed on delivered orders');
 if([...db.returns.values()].some(r=>r.orderId===orderId&&['requested','approved'].includes(r.status)))
  throw err(409,'a return already exists for this order');
 const items=productIds?.length?o.items.filter(i=>productIds.includes(i.productId)):o.items;
 if(!items.length)throw err(400,'no returnable items selected');
 const ret={id:randomUUID(),orderId,userId:o.userId,items,reason:String(reason).trim()||'Not specified',
  status:'requested',refundAmount:null,createdAt:now(),decidedAt:null};
 db.returns.set(ret.id,ret);o.returnStatus='requested';return ret;}
export const listReturns=(db,user)=>[...db.returns.values()]
 .filter(r=>user.role==='admin'||r.userId===user.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
export function decideReturn(db,returnId,{approve=true,actor}={}){
 const ret=db.returns.get(returnId);if(!ret)throw err(404,'return not found');
 if(ret.status!=='requested')throw err(409,`return already ${ret.status}`);
 const o=db.orders.get(ret.orderId);ret.decidedAt=now();
 if(!approve){ret.status='rejected';if(o)o.returnStatus='rejected';
  if(actor)audit(db,actor,'return.reject',ret.id,{orderId:ret.orderId});return ret;}
 // Mock refund + restock (prod: gateway refund, restock after warehouse QC).
 ret.refundAmount=ret.items.length===o.items.length?o.total:money(ret.items.reduce((s,i)=>s+i.lineTotal,0));
 ret.status='approved';
 for(const i of ret.items){const p=db.products.get(i.productId);if(p)p.stock+=i.qty;}
 o.returnStatus='approved';o.paymentStatus='refunded_mock';
 o.refund={amount:ret.refundAmount,at:now(),method:'mock_original_payment'};
 o.timeline.push({status:'return_approved',at:now(),note:`Return approved, ₹${ret.refundAmount} refunded (mock), stock restored`});
 enqueueJob(db,'refund_processed',{orderId:o.id,amount:ret.refundAmount});
 notify(db,o.userId,'refund','Refund processed',`₹${ret.refundAmount} refunded for order ${o.id.slice(0,8)} (mock)`,{orderId:o.id});
 if(actor)audit(db,actor,'return.approve',ret.id,{orderId:ret.orderId,refundAmount:ret.refundAmount});
 return ret;}

/* Payment webhook: HMAC-signed, idempotent */
export const signWebhookPayload=(payload,secret=WEBHOOK_SECRET)=>
 createHmac('sha256',secret).update(typeof payload==='string'?payload:JSON.stringify(payload)).digest('hex');
export function handlePaymentWebhook(db,payload,signature,rawBody){
 const expected=signWebhookPayload(rawBody??JSON.stringify(payload));
 const a=Buffer.from(String(signature||'')),b=Buffer.from(expected);
 if(a.length!==b.length||!timingSafeEqual(a,b))throw err(401,'invalid webhook signature','bad_signature');
 if(!payload?.id||!payload?.type||!payload?.data?.orderId)throw err(400,'webhook id, type and data.orderId required');
 if(db.webhookEvents.has(payload.id))return{...db.webhookEvents.get(payload.id),duplicate:true};
 const o=db.orders.get(payload.data.orderId);if(!o)throw err(404,'order not found for webhook');
 if(payload.data.amount!=null&&money(Number(payload.data.amount))!==o.total)
  throw err(400,'webhook amount does not match order total','amount_mismatch');
 const map={'payment.captured':'paid','payment.paid':'paid','payment.failed':'failed','refund.processed':'refunded'};
 if(!map[payload.type])throw err(400,`unsupported webhook type ${payload.type}`);
 o.paymentStatus=map[payload.type];
 o.timeline.push({status:`payment_${map[payload.type]}`,at:now(),note:`Webhook ${payload.type} (${payload.id})`});
 const result={received:true,duplicate:false,eventId:payload.id,orderId:o.id,paymentStatus:o.paymentStatus};
 db.webhookEvents.set(payload.id,result);
 audit(db,'webhook','payment.webhook',o.id,{type:payload.type,eventId:payload.id});
 return result;}

/* Analytics */
export const lowStockAlerts=(db,threshold=LOW_STOCK_THRESHOLD)=>[...db.products.values()]
 .filter(p=>p.stock<=threshold).sort((a,b)=>a.stock-b.stock)
 .map(p=>({productId:p.id,name:p.name,category:p.category,stock:p.stock,
  severity:p.stock===0?'out_of_stock':p.stock<=2?'critical':'low'}));
export function adminAnalytics(db){const orders=[...db.orders.values()];
 const grossRevenue=money(orders.reduce((s,o)=>s+o.total,0));
 const refunds=money(orders.reduce((s,o)=>s+(o.refund?.amount||0),0));
 const ordersByStatus=Object.fromEntries(ORDER_FLOW.map(s=>[s,0]));
 for(const o of orders)if(o.status in ordersByStatus)ordersByStatus[o.status]++;
 const byProduct=new Map(),byCategory=new Map();
 for(const o of orders)for(const i of o.items){
  const p=byProduct.get(i.productId)||{productId:i.productId,name:i.name,qtySold:0,revenue:0};
  p.qtySold+=i.qty;p.revenue=money(p.revenue+i.lineTotal);byProduct.set(i.productId,p);
  byCategory.set(i.category,money((byCategory.get(i.category)||0)+i.lineTotal));}
 const m=db.metrics;
 return{revenue:money(grossRevenue-refunds),grossRevenue,refunds,orders:orders.length,
  products:db.products.size,users:db.users.size,
  averageOrderValue:orders.length?money(grossRevenue/orders.length):0,ordersByStatus,
  topProducts:[...byProduct.values()].sort((a,b)=>b.qtySold-a.qtySold).slice(0,5),
  categoryRevenue:[...byCategory.entries()].map(([category,revenue])=>({category,revenue})).sort((a,b)=>b.revenue-a.revenue),
  lowStockAlerts:lowStockAlerts(db),
  returns:{total:db.returns.size,pending:[...db.returns.values()].filter(r=>r.status==='requested').length},
  conversion:{searches:m.searches,productViews:m.productViews,cartAdds:m.cartAdds,checkouts:m.checkouts,
   wishlistAdds:m.wishlistAdds,cartToOrderRate:m.cartAdds?money(m.checkouts/m.cartAdds*100):0,
   viewToOrderRate:m.productViews?money(m.checkouts/m.productViews*100):0},
  jobs:{queued:db.jobs.filter(j=>j.status==='queued').length,done:db.jobs.filter(j=>j.status==='done').length}};}
export function adminStats(db){const a=adminAnalytics(db);
 return{products:a.products,orders:a.orders,revenue:a.revenue,grossRevenue:a.grossRevenue,refunds:a.refunds,
  users:a.users,averageOrderValue:a.averageOrderValue,ordersByStatus:a.ordersByStatus,
  lowStock:a.lowStockAlerts.map(x=>x.name),lowStockAlerts:a.lowStockAlerts};}

/* Rate limiting (prod: Redis INCR+EXPIRE) */
export function createRateLimiter({limit=300,windowMs=60000}={}){const hits=new Map();
 return{limit,windowMs,check(key,at=Date.now()){
  const ws=Math.floor(at/windowMs)*windowMs,k=`${key}:${ws}`;
  const count=(hits.get(k)||0)+1;hits.set(k,count);
  if(hits.size>10000)for(const k2 of hits.keys())if(!k2.endsWith(`:${ws}`))hits.delete(k2);
  return{allowed:count<=limit,count,remaining:Math.max(0,limit-count),
   resetAt:new Date(ws+windowMs).toISOString(),retryAfterSeconds:Math.max(1,Math.ceil((ws+windowMs-at)/1000))};}};}

/* Seed: 12 INR products, demo + admin users, coupons */
export function seed(db){
 const rows=[['Wireless Headphones','audio',2999,25,4.6],['Bluetooth Speaker','audio',1999,18,4.4],
  ['Mechanical Keyboard','computing',4499,12,4.8],['USB-C Hub','computing',1499,40,4.3],
  ['Running Shoes','fitness',3499,20,4.5],['Yoga Mat','fitness',899,50,4.2],
  ['Ceramic Mug Set','home',699,60,4.7],['Desk Lamp','home',1299,15,4.4],
  ['Smart Watch','wearables',5999,10,4.6],['Fitness Band','wearables',1799,2,4.1],
  ['Laptop Stand','computing',1199,30,4.5],['Noise-Cancel Earbuds','audio',2499,22,4.7]];
 rows.forEach(([name,category,price,stock,rating])=>addProduct(db,{name,category,price,stock,rating}));
 createUser(db,{name:'Demo User',email:'demo@shopstack.dev',password:'demo12345'});
 createUser(db,{name:'ShopStack Admin',email:'admin@shopstack.dev',password:'admin12345',role:'admin'});
 createCoupon(db,{code:'WELCOME10',type:'percent',value:10,maxDiscount:500,minOrder:499,expiresAt:'2027-12-31T23:59:59.000Z'});
 createCoupon(db,{code:'FLAT200',type:'flat',value:200,minOrder:1499,expiresAt:'2027-12-31T23:59:59.000Z'});
 createCoupon(db,{code:'EXPIRED10',type:'percent',value:10,expiresAt:'2020-01-01T00:00:00.000Z'});
 return db;}
