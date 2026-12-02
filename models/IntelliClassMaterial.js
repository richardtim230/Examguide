import mongoose from 'mongoose';
const {Schema,model}=mongoose;
const VisualSchema=new Schema({mimeType:{type:String,required:true},data:{type:String,required:true},label:String},{_id:false});
const IntelliClassMaterialSchema=new Schema({owner:{type:Schema.Types.ObjectId,ref:'User',required:true,index:true},room:{type:Schema.Types.ObjectId,ref:'IntelliClassRoom',required:true,index:true},originalName:{type:String,required:true},mimeType:String,size:Number,kind:{type:String,enum:['document','pdf','presentation','image'],default:'document'},extractedText:{type:String,default:''},chunks:[{page:Number,text:String}],visuals:{type:[VisualSchema],default:[]},slideCount:Number,processingStatus:{type:String,enum:['ready','failed'],default:'ready'}},{timestamps:true});
IntelliClassMaterialSchema.index({room:1,createdAt:-1});
export default model('IntelliClassMaterial',IntelliClassMaterialSchema);
