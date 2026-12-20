const mongoose = require('mongoose');

const seatSchema = new mongoose.Schema({
    seatNumber: { type: String, required: true }, // e.g. A1, A2 ... D8
    status: {
        type: String,
        enum: ['available', 'booked'],
        default: 'available'
    },
    bookedBy: { type: String, default: null },
    bookedAt: { type: Date, default: null }
});

const eventSchema = new mongoose.Schema({
    title: { type: String, required: true },
    venue: { type: String, required: true },
    date: { type: String, required: true },
    price: { type: Number, required: true },
    seats: [seatSchema]
});

module.exports = mongoose.model('Event', eventSchema);