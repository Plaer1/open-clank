package dev.openclank.companion;

import android.app.Activity;
import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.*;
import android.graphics.drawable.*;
import android.view.*;
import android.widget.*;
import java.io.InputStream;
import java.util.Random;
import org.json.JSONObject;

final class Brand {
    static final int SKY=0xff62c7e8, GOLD=0xfff6be48, LIME=0xffa8de53, CORAL=0xffff776e,
        PINK=0xffed6ab0, LILAC=0xffb7a7e8, INK=0xff0e0f12;
    static final int[] STRIPE={SKY,GOLD,LIME,CORAL,PINK,LILAC};
    final Context context;
    final int bg,fg,panel,border,accent;
    final boolean light;
    final Typeface regular,bold;
    private final Bitmap logo;
    private final String pattern;
    private final float intensity,scale;
    private final int effect;

    Brand(Context context, JSONObject appearance) {
        this.context=context;
        var assets=context.getAssets();
        regular=Typeface.createFromAsset(assets,"ComicClank-Regular.ttf");
        bold=Typeface.createFromAsset(assets,"ComicClank-Bold.ttf");
        boolean day=(context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_NO;
        String name=appearance.optString("name",day ? "clanker-light" : "clanker-dark");
        try (InputStream palettes=assets.open("themes.json"); InputStream image=assets.open("logo.png")) {
            logo=BitmapFactory.decodeStream(image);
            JSONObject themes=new JSONObject(new java.util.Scanner(palettes,"UTF-8").useDelimiter("\\A").next());
            JSONObject base=themes.getJSONObject(themes.has(name)?name:"clanker-dark");
            JSONObject colors=appearance.optJSONObject("colors");
            if (colors==null) colors=new JSONObject();
            bg=color(colors,"bg",base.getString("bg"));
            panel=color(colors,"panel",base.getString("panel"));
            fg=color(colors,"fg",base.getString("fg"));
            border=color(colors,"border",base.getString("border"));
            accent=color(colors,"red",base.getString("red"));
            light=Color.luminance(bg)>.46f;
            pattern=appearance.optString("pattern",base.optString("pattern"));
            intensity=(float)Math.min(1,Math.max(0,appearance.optDouble("effectIntensity",.24)));
            scale=(float)Math.min(3,Math.max(.5,appearance.optDouble("effectSize",1.8)));
            effect=color(appearance,"effectColor",light?"#2469D8":"#62C7E8");
        } catch(Exception e) { throw new IllegalStateException("Missing companion artwork",e); }
    }
    private static int color(JSONObject palette,String role,String fallback) {
        String hex=palette.optString(role);
        return Color.parseColor(hex.matches("#[A-Fa-f0-9]{6}")?hex:fallback);
    }
    int dp(float x) { return Math.round(x*context.getResources().getDisplayMetrics().density); }
    void window(Activity a) {
        a.getWindow().setBackgroundDrawable(new ColorDrawable(bg));
        int flags=WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        a.getWindow().getDecorView().getWindowInsetsController().setSystemBarsAppearance(light?flags:0,flags);
    }
    GradientDrawable box(int fill, int edge, int radius) {
        GradientDrawable d=new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(radius));
        d.setStroke(dp(1),edge);
        return d;
    }
    Drawable raised(int fill) {
        LayerDrawable layers=new LayerDrawable(new Drawable[]{box(INK,INK,9),box(fill,INK,9)});
        layers.setLayerInset(1,0,0,0,dp(3));
        return layers;
    }
    void button(Button b,int fill) {
        b.setTextColor(fill==panel?fg:Color.luminance(fill)>.3f?INK:Color.WHITE);
        b.setTypeface(bold);
        b.setAllCaps(false);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x36000000),raised(fill),null));
        b.setMinHeight(dp(52));
        b.setPadding(dp(12),dp(10),dp(12),dp(13));
    }
    View header() {
        View banner=new View(context) {
            final Paint pen=new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            final RectF bounds=new RectF();
            @Override protected void onDraw(Canvas canvas) {
                float w=Math.min(getWidth(),dp(268)), h=w*logo.getHeight()/logo.getWidth();
                float left=(getWidth()-w)/2, top=(getHeight()-h-dp(9))/2;
                bounds.set(left,top,left+w,top+h);
                if (light) {
                    pen.setColorFilter(new PorterDuffColorFilter(INK,PorterDuff.Mode.SRC_IN));
                    for(int i=0;i<12;i++){
                        int save=canvas.save();
                        canvas.translate((float)Math.cos(i*Math.PI/6)*dp(1.1f),(float)Math.sin(i*Math.PI/6)*dp(1.1f));
                        canvas.drawBitmap(logo,null,bounds,pen);
                        canvas.restoreToCount(save);
                    }
                    pen.setColorFilter(null);
                }
                canvas.drawBitmap(logo,null,bounds,pen);
                for(int i=0;i<STRIPE.length;i++){
                    pen.setColor(STRIPE[i]);
                    canvas.drawRect(getWidth()*i/6f,getHeight()-dp(4),getWidth()*(i+1)/6f,getHeight(),pen);
                }
            }
        };
        banner.setLayoutParams(new LinearLayout.LayoutParams(-1,dp(74)));
        banner.setContentDescription("Open Clank");
        return banner;
    }
    // A static interpretation keeps pairing and file transfer independent of frame timers.
    Drawable background() {
        return new Drawable(){
            final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
            final Random random=new Random();
            @Override public void draw(Canvas c){
                c.drawColor(bg);
                if(pattern.isEmpty() || pattern.equals("none") || intensity==0) return;
                int w=getBounds().width(), h=getBounds().height();
                int step=dp(18+scale*6);
                random.setSeed(pattern.hashCode());
                p.setStrokeWidth(dp(1));
                p.setStrokeCap(Paint.Cap.ROUND);
                p.setStyle(Paint.Style.STROKE);
                int alpha=(int)(Math.min(.6,intensity)*136);
                if(pattern.contains("weave") || pattern.equals("clanker-blueprint") || pattern.equals("clanker-routefield")){
                    p.setColor(effect); p.setAlpha(alpha);
                    for(int y=-step;y<h+step;y+=step)
                        for(int x=-step;x<w+step;x+=step){
                            if(pattern.equals("clanker-kene-weave")){
                                c.drawLine(x,y+step/2f,x+step/2f,y,p);
                                c.drawLine(x+step/2f,y,x+step,y+step/2f,p);
                            } else {
                                c.drawLine(x,y,x+step,y,p);
                                if(random.nextInt(3)==0) c.drawLine(x,y,x,y+step,p);
                                if(random.nextInt(5)==0) c.drawCircle(x,y,dp(3),p);
                            }
                        }
                    return;
                }
                p.setStyle(Paint.Style.FILL);
                for(int i=0;i<Math.min(620,2*w*h/(step*step));i++){
                    float x=random.nextFloat()*w,y=random.nextFloat()*h;
                    p.setColor(i%3==0?effect:STRIPE[i%6]); p.setAlpha(alpha*2);
                    if(pattern.equals("clanker-starfield")) {
                        c.drawLine(x,y,x+(x-w*.5f)*.06f,y+(y-h*.5f)*.06f,p);
                        c.drawCircle(x,y,dp(1),p);
                    } else if(pattern.contains("rain") || pattern.contains("drift") || pattern.equals("petals")){
                        p.setTextSize(dp(10*scale));
                        c.drawText(pattern.contains("emoji")?"✦":pattern.contains("matrix")?""+(i%2):"◆",x,y,p);
                    } else c.drawCircle(x,y,dp(1+random.nextFloat()*scale),p);
                }
            }
            public void setAlpha(int a){}
            public void setColorFilter(ColorFilter f){}
            public int getOpacity(){return PixelFormat.OPAQUE;}
        };
    }
}
